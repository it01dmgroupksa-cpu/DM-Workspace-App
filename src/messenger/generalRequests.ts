import {currentSession, erpCall} from './session';

// The General requests bot (panel: lib/messenger/general-requests.ts, flag messenger.general_requests). Its chat
// shows New request and Request history. New request goes to ERP from the phone, as the signed-in person
// (ERP API durar_general_request, the way approval cards call durar_doc_approval_decide): ERP makes the
// General Request Form and submits it on its usual route (the line manager, or the fleet check for a vehicle).
// The approvers' card, with the prices typed here, then comes back into the chat with a line at every step.

export type GeneralRequests = {
  conversationId: string;
  types: string[];
  units: string[];
};

export type RequestItem = {name: string; qty: number; unit: string; price: number};
export type NewRequest = {
  clientId: string;
  type: string;
  description: string;
  details: string;
  items: RequestItem[];
  photo?: {base64: string; name: string} | null;
};

// What the bootstrap sent: the bar shows only with the flag and a chat to show it in.
export function readGeneralRequests(raw: any): GeneralRequests | null {
  if (!raw || typeof raw.conversationId !== 'string' || !raw.conversationId) return null;
  const list = (v: any) => (Array.isArray(v) ? v.filter((x: any) => typeof x === 'string' && x) : []);
  const types = list(raw.types);
  const units = list(raw.units);
  if (!types.length || !units.length) return null;
  return {conversationId: raw.conversationId, types, units};
}

// The form's own check, in the words ERP would use (ERP checks it all again).
export function requestProblem(r: Pick<NewRequest, 'description' | 'items'>): 'gr.need.description' | 'gr.need.items' | null {
  if (r.description.trim().length < 3) return 'gr.need.description';
  if (!r.items.length || r.items.length > 20 || r.items.some(i => !i.name.trim() || !(i.qty > 0))) return 'gr.need.items';
  return null;
}

// Rows the person left empty don't count; a row with only a price still asks for its name.
export const filledItems = (items: RequestItem[]) => items.filter(i => i.name.trim() || i.price > 0);

// What the request comes to, from the prices typed: shown in the form, not sent (ERP adds up its own).
export const requestTotal = (items: RequestItem[]) => items.reduce((sum, i) => sum + i.qty * i.price, 0);
export const riyals = (n: number) => n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

export function requestArgs(r: NewRequest) {
  return {
    action: 'submit',
    client_id: r.clientId,
    request_type: r.type,
    description: r.description.trim(),
    details: r.details.trim(),
    items: JSON.stringify(
      r.items.map(i => ({name: i.name.trim(), description: i.name.trim(), qty: i.qty, unit: i.unit, price: i.price > 0 ? i.price : 0})),
    ),
    ...(r.photo ? {image: r.photo.base64, image_name: r.photo.name} : {}),
  };
}

// Sends the request; the same clientId again (a retry after a dropped connection) gets the same request back.
export async function sendGeneralRequest(r: NewRequest): Promise<{name: string; state: string}> {
  const sid = currentSession()?.sid;
  if (!sid) throw new Error('Sign in to Messenger.');
  return (await erpCall('durar_general_request', requestArgs(r), sid, 60_000)).message;
}
