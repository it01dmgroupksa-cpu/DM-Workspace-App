import {useSyncExternalStore} from 'react';
import {AppState, type NativeEventSubscription} from 'react-native';
import {logError} from './errorLog';
import {money, type DocumentApproval} from './documents';

// "Waiting for me" (the ⏳ button on the chat list and its screen) and the ready-made Reject reasons, both
// from the panel (lib/approvals/pending.ts and waiting.ts there). Messenger's bootstrap gives a link signed
// for this person (pendingApprovals) and the reasons (rejectReasons). An older panel gives neither: the
// button stays hidden, and the Reject box offers the default reasons below.
// The list is read when Messenger starts, when the app comes back to the front, a moment after a card
// changes (someone decided it; only for someone who decides cards), after this person decides one, and
// when the screen opens or is pulled. Air tickets waiting for the travel approver are in it too.

export type DocSummary = Pick<DocumentApproval, 'kind' | 'doctype' | 'name' | 'state'> &
  Partial<Pick<DocumentApproval, 'date' | 'currency' | 'total' | 'netTotal' | 'partyName' | 'salesPerson' | 'division' | 'lineCount'>> & {
    vehicle?: {plate: string; category?: string | null} | null;
    request?: {type?: string | null; subject?: string | null} | null;
  };
// An air ticket waiting for the travel approver (the CEO), in his chat with the coordinator who sent it.
export type TicketSummary = {
  kind: 'travel';
  doctype: 'Travel Request';
  name: string;
  state: string;
  date?: string | null; // the first flight's day
  currency?: string | null;
  total?: number | null; // none with a shortlist of options
  partyName?: string | null; // who flies
  route?: string | null; // "RUH → COK"
  options?: number | null;
};
export type CardSummary = DocSummary | TicketSummary;
// One card waiting for me: where it is (its chat and message) and since when (ISO).
export type PendingItem = {messageId: string; conversationId: string; group: string; since: string; card: CardSummary};
export type Pending = {
  supported: boolean; // the panel gave a link
  items: PendingItem[];
  approver: boolean; // this person gets buttons on cards: the button shows even with nothing waiting
  loading: boolean;
  error: boolean;
  loadedAt: number;
};

const str = (v: unknown, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '');
const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

// The panel's answer, checked: anything malformed is left out rather than drawn.
export function pendingView(json: unknown): {items: PendingItem[]; approver: boolean} | null {
  if (!isObject(json) || !Array.isArray(json.items)) return null;
  const items: PendingItem[] = [];
  for (const x of json.items.slice(0, 200)) {
    if (!isObject(x) || !isObject(x.card)) continue;
    const messageId = str(x.messageId, 64);
    const conversationId = str(x.conversationId, 64);
    const since = str(x.since, 40);
    const card = x.card as CardSummary;
    if (!messageId || !conversationId || !Number.isFinite(Date.parse(since)) || !str(card.doctype) || !str(card.name)) continue;
    // An air ticket (a newer panel), else a document card.
    const kind = card.kind === 'travel' && card.doctype === 'Travel Request' ? 'travel' : 'document';
    items.push({messageId, conversationId, group: str(x.group, 200), since, card: {...card, kind} as CardSummary});
  }
  return {items, approver: !!json.approver || items.length > 0};
}

// An air ticket's line: who flies · route · the fare, or how many options there are to pick from.
export function ticketLine(card: TicketSummary, optionsLabel: (n: number) => string) {
  const fare = card.options ? optionsLabel(card.options) : card.total ? money(card.total, card.currency) : '';
  return [card.partyName, card.route, fare].filter(Boolean).join(' · ');
}

// A card came or changed in a chat (someone decided it, or a new one arrived): whether "Waiting for me" should
// read again. Only for someone who decides cards, or whom this card names: nobody else's list changes with it
// (they read again on coming back to the front).
export function touchesPending(approval: unknown, me?: string | null): boolean {
  if (!isObject(approval) || !(approval.kind === 'document' || approval.doctype === 'Travel Request')) return false;
  if (current.approver) return true;
  const user = (me || '').toLowerCase();
  if (!user || !isObject(approval.actors)) return false;
  return Object.values(approval.actors).some(
    list => Array.isArray(list) && list.some(u => typeof u === 'string' && u.toLowerCase() === user),
  );
}

const EMPTY: Pending = {supported: false, items: [], approver: false, loading: false, error: false, loadedAt: 0};
let link: string | null = null;
let owner = ''; // whose link it is (Messenger's user, in lower case)
let current: Pending = EMPTY;
let generation = 0; // a new source (sign-in, sign-out) makes answers for the old one land nowhere
let timer: ReturnType<typeof setTimeout> | null = null;
let running: Promise<void> | null = null;
let again = false;
let appState: NativeEventSubscription | null = null;
const listeners = new Set<() => void>();
function set(next: Partial<Pending>) {
  current = {...current, ...next};
  listeners.forEach(fn => fn());
}

// Someone with no buttons on cards (and nothing waiting) is read again on coming back to the front at most
// this often: a card that names them still reads it at once (touchesPending, store.tsx onMessage).
export const IDLE_REFRESH_MS = 30 * 60_000;

// From Messenger's bootstrap: the signed link, the reasons and whose they are (null when signing out).
export function setPendingSource(next: unknown, reasonList?: unknown, user?: string | null) {
  setRejectReasons(reasonList);
  const value = typeof next === 'string' && /^https:\/\//.test(next) ? next : null;
  const who = value ? (user || '').toLowerCase() : '';
  if (value && link && who === owner) {
    // Messenger started again for the same person: the panel signs a new link each time. What shows stays
    // until the new link's answer comes.
    link = value;
    refreshPendingSoon(0);
    return;
  }
  if (value === link && who === owner) return;
  // Someone else (or nobody): nothing of the last person's list stays, and an answer still on its way for
  // their link lands nowhere.
  link = value;
  owner = who;
  generation += 1;
  if (timer) clearTimeout(timer);
  timer = null;
  current = {...EMPTY, supported: !!value};
  listeners.forEach(fn => fn());
  appState?.remove();
  appState = null;
  if (!value) return;
  // Back to the front: what was decided meanwhile.
  appState = AppState.addEventListener('change', s => {
    if (s !== 'active') return;
    if (!current.approver && current.loadedAt && Date.now() - current.loadedAt < IDLE_REFRESH_MS) return;
    refreshPendingSoon(500);
  });
  refreshPendingSoon(0);
}

export function refreshPendingSoon(ms = 2000) {
  if (!link) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    refreshPending().catch(() => {});
  }, ms);
}

export async function refreshPending(): Promise<void> {
  if (!link) return;
  if (running) {
    again = true; // one more read after this one: something changed while it was on its way
    return running;
  }
  const mine = generation;
  const url = link;
  running = (async () => {
    set({loading: true});
    const abort = new AbortController();
    const stop = setTimeout(() => abort.abort(), 15_000);
    try {
      const res = await fetch(url, {headers: {Accept: 'application/json'}, signal: abort.signal});
      if (!res.ok) throw new Error(`Waiting for me: the panel answered ${res.status}`);
      const view = pendingView(await res.json());
      if (!view) throw new Error('Waiting for me: the panel sent something unexpected');
      if (mine === generation) set({...view, loading: false, error: false, loadedAt: Date.now()});
    } catch (error: any) {
      if (mine !== generation) return;
      set({loading: false, error: true});
      // A phone offline is not an error worth reporting.
      if (!/network request failed|abort/i.test(String(error?.message || error))) logError('panel', error, {what: 'waiting for me'});
    } finally {
      clearTimeout(stop);
    }
  })();
  try {
    await running;
  } finally {
    running = null;
    if (again) {
      again = false;
      refreshPendingSoon(0);
    }
  }
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
export const pendingNow = () => current;
export function usePending(): Pending {
  return useSyncExternalStore(subscribe, pendingNow, pendingNow);
}

// ---- ready-made Reject reasons ----
// Shown above the reason box when rejecting a document card (Reject, and Reject on an approved one). The
// chip reads in the card's language; the box is filled in English, ERP's language, what the requester
// reads. Optional: the person can still write their own (ERP needs a reason to reject).
export type RejectReason = {en: string; ar?: string; doctypes?: string[]};
const SALES = ['Sales Order', 'Quotation'];
const BUYING = ['Purchase Order', 'Materials Service General Request Form', 'Vehicle Expense Request'];
export const DEFAULT_REJECT_REASONS: RejectReason[] = [
  {en: 'Margin too low', ar: 'هامش الربح منخفض', doctypes: SALES},
  {en: 'Please attach the cost sheet', ar: 'يرجى إرفاق ورقة التكلفة', doctypes: SALES},
  {en: "Customer's credit is overdue", ar: 'مستحقات العميل متأخرة', doctypes: SALES},
  {en: 'Price too high', ar: 'السعر مرتفع', doctypes: BUYING},
  {en: 'Wrong items or quantities', ar: 'أصناف أو كميات غير صحيحة'},
  {en: 'Please call me', ar: 'يرجى الاتصال بي'},
];
let reasons: RejectReason[] = DEFAULT_REJECT_REASONS;
// The panel's list ([] = none); anything that isn't a list (an older panel) keeps the default.
export function setRejectReasons(list: unknown) {
  if (!Array.isArray(list)) {
    reasons = DEFAULT_REJECT_REASONS;
    return;
  }
  reasons = list
    .filter(isObject)
    .map(x => ({
      en: str(x.en, 200).trim(),
      ar: str(x.ar, 200).trim() || undefined,
      doctypes: Array.isArray(x.doctypes) ? x.doctypes.map((d: unknown) => str(d, 140)).filter(Boolean) : undefined,
    }))
    .filter(x => !!x.en)
    .slice(0, 20);
}
export function reasonsFor(doctype: string, lang: 'en' | 'ar'): {label: string; text: string}[] {
  return reasons
    .filter(r => !r.doctypes?.length || r.doctypes.includes(doctype))
    .map(r => ({label: (lang === 'ar' && r.ar) || r.en, text: r.en}));
}
// A chip adds its reason to what is written (once): "Margin too low. Please call me".
export function withReason(current: string, reason: string) {
  const now = current.trim();
  if (!now) return reason;
  if (hasReason(now, reason)) return now;
  return `${now.replace(/[.;,\s]+$/, '')}. ${reason}`;
}
export const hasReason = (current: string, reason: string) => current.toLowerCase().includes(reason.toLowerCase());
// Tapped again, a chip takes its reason out (with the ". " that joined it); what was typed stays.
export function toggleReason(current: string, reason: string) {
  if (!hasReason(current, reason)) return withReason(current, reason);
  const at = current.toLowerCase().indexOf(reason.toLowerCase());
  const before = current.slice(0, at).replace(/[.;,\s]+$/, '');
  const after = current.slice(at + reason.length).replace(/^[.;,\s]+/, '');
  return before && after ? `${before}. ${after}` : before || after;
}
