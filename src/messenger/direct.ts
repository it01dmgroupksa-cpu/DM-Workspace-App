import {PANEL_ORIGIN} from './config';
import {logError} from './errorLog';
import {withStatus} from './errors';

// Messenger's direct path: ERP only signs a short ticket (durar_messenger_direct, no call out
// of ERP), and the phone calls the panel itself. ERP then never waits on the panel, so a panel
// or DNS outage cannot hold ERP's workers. The panel decides per person (flag
// messenger.direct); while it is off, or when ERP's script is missing, the relay
// (durar_messenger) takes the call as before.
export const DIRECT_URL = `${PANEL_ORIGIN}/api/messenger/v1/api`;
const TICKETS = 'durar_messenger_direct';
// Operations that name other employees: ERP proves they are active employees (the relay's check).
const NAMES_USERS: Record<string, 'user' | 'users'> = {
  'conversations.direct': 'user',
  'groups.create': 'users',
  'groups.add': 'users',
  'broadcasts.create': 'users',
  'broadcasts.update': 'users',
};

type ErpCall = (method: string, body: Record<string, unknown>) => Promise<any>;
type Fetch = typeof fetch;
type Ticket = {token: string; expires: number};

// For tests, and so a signed-out phone forgets its ticket.
export const state = {off: false, offUntil: 0, ticket: null as Ticket | null, sid: ''};
export function resetDirect() {
  state.off = false;
  state.offUntil = 0;
  state.ticket = null;
  state.sid = '';
}
function directOff(minutes: number) {
  state.off = true;
  state.offUntil = Date.now() + minutes * 60_000;
}
// The relay is the right path when the panel was never asked.
class UseRelay extends Error {}

async function ticketFor(erp: ErpCall, sid: string, renew: boolean) {
  const now = Date.now() / 1000;
  if (!renew && state.ticket && state.sid === sid && state.ticket.expires - now > 60) return state.ticket.token;
  const message = await erp(TICKETS, {operation: 'session'});
  // Not a ticket (an older or broken script): never kept, and the relay for half an hour.
  if (typeof message?.token !== 'string' || !message.token) throw withStatus('Messenger direct is not available', 404);
  state.ticket = {token: message.token, expires: Number(message.expires) || now + 300};
  state.sid = sid;
  return state.ticket.token;
}
function proofFor(erp: ErpCall, operation: string, data: Record<string, unknown>) {
  const field = NAMES_USERS[operation];
  if (field && data[field] != null)
    return erp(TICKETS, {operation: 'people', users: JSON.stringify(field === 'user' ? [data[field]] : data[field])});
  if (operation === 'directory') return erp(TICKETS, {operation: 'people'});
  return Promise.resolve(undefined);
}
async function post(fetcher: Fetch, operation: string, data: unknown, token: string, people: unknown) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetcher(DIRECT_URL, {
      method: 'POST',
      credentials: 'omit',
      headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json'},
      body: JSON.stringify({operation, data, people}),
      signal: controller.signal,
    });
    return {response, body: (await response.json().catch(() => ({}))) as any};
  } catch (cause: any) {
    // It may have reached the panel: an outage, as the relay reports one (the outbox retries,
    // and sends carry a clientId). The next minute goes by the relay.
    directOff(1);
    logError('erp', `Direct request failed: ${cause?.name === 'AbortError' ? 'timed out' : cause?.message || 'no connection'}`, {operation});
    throw withStatus('No connection. Check your network.', 0);
  } finally {
    clearTimeout(timer);
  }
}

// One Messenger operation by the direct path. Throws UseRelay when the relay should take it.
export async function directOperation<T>(
  erp: ErpCall,
  sid: string,
  operation: string,
  data: Record<string, unknown>,
  fetcher: Fetch = fetch,
): Promise<T> {
  if (state.off && Date.now() > state.offUntil) state.off = false;
  if (state.off) throw new UseRelay();
  let token: string;
  let people: unknown;
  try {
    token = await ticketFor(erp, sid, false);
    people = await proofFor(erp, operation, data);
  } catch (error: any) {
    // ERP refused a person named in the request (not an active employee): the relay refuses the same.
    if (error.status === 417 && !/not available|configuration/i.test(error.message)) throw error;
    // ERP's refusal of the session itself: the caller signs out, as with the relay.
    if ((error.status === 401 || error.status === 403) && !/not available/i.test(error.message)) throw error;
    // The script is missing, or ERP is unwell: the panel was not asked.
    directOff(/not available|configuration/i.test(error.message) || error.status === 404 ? 30 : 1);
    throw new UseRelay();
  }
  let {response, body} = await post(fetcher, operation, data, token, people);
  if (response.status === 401) {
    // The ticket ran out or was refused; the operation did not run. One new ticket, then the relay.
    try {
      token = await ticketFor(erp, sid, true);
    } catch {
      directOff(1);
      throw new UseRelay();
    }
    ({response, body} = await post(fetcher, operation, data, token, people));
    if (response.status === 401) {
      directOff(10);
      throw new UseRelay();
    }
  }
  if (response.ok && body.ok) {
    // The bell (ERP Notification Log) the relay used to write: the panel signs it, ERP checks it.
    if (body.bell) erp(TICKETS, {operation: 'bell', token: body.bell.token, payload: body.bell.payload}).catch(() => {});
    return body.result as T;
  }
  // 503: switched off for this person (checked before anything runs), or not ready: the relay.
  if (response.status === 503) {
    directOff(10);
    throw new UseRelay();
  }
  const message = String(body.error || 'Messenger request failed').slice(0, 300);
  // A 5xx may have half-run: an outage, as the relay reports it (the outbox retries).
  if (response.status >= 500) {
    directOff(1);
    throw withStatus(message, response.status);
  }
  // The panel's refusal, in the relay's shape (ERP answers a refusal with 417 and the panel's text).
  throw withStatus(message, response.status === 429 || response.status === 408 ? response.status : 417);
}
export function isUseRelay(error: unknown) {
  return error instanceof UseRelay;
}
