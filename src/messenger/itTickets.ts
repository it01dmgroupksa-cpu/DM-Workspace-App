import {currentSession, erpCall} from './session';

// The IT support bot (panel: lib/messenger/it-tickets.ts, flag messenger.it_tickets). Its chat shows New ticket and
// My tickets. Both talk to ERP from the phone, as the signed-in person (ERP API durar_it_ticket): ERP says who sees a
// ticket and what they can do with it (`can`); the screens only follow that. The ticket's card and the bot's messages
// about it come back into the chat.

export type ItTickets = {conversationId: string; categories: string[]; priorities: string[]};
export type TicketAction = 'assign' | 'start' | 'wait' | 'solve' | 'reply' | 'reopen' | 'cancel';
export type TicketRow = {
  name: string;
  subject: string;
  category: string;
  priority: string;
  state: string;
  updated: string;
  requester: string;
  assignee: {user: string; name: string} | null;
  mine: boolean;
};
export type TicketStep = {n: number; at: string; by: string; kind: string; text: string; who: string};
export type Ticket = TicketRow & {can: string[]; details: string; photo: number; openedBy: string; log: TicketStep[]};
export type TicketList = {manager: boolean; technicians: {user: string; name: string}[]; tickets: TicketRow[]};
export type TicketPerson = {employee: string; name: string; department: string};
export type NewTicket = {
  clientId: string;
  subject: string;
  category: string;
  priority: string;
  details: string;
  employee?: string;
  photo?: {base64: string; name: string} | null;
};

// A ticket's card in the chat (panel: ticketCard). One per ticket and person; the panel rewrites it with every step.
export type TicketCardData = {
  doctype: 'IT Help Desk Request';
  name: string;
  subject: string;
  details: string;
  category: string;
  priority: string;
  state: string;
  requester: string;
  assignee: string;
  last: {kind: string; by: string; who: string; text: string; at: string} | null; // null: no longer theirs to read
  buttons: string[]; // open, assign, start, solve
  seq: number;
};
export const isTicketCard = (a: unknown): a is TicketCardData =>
  !!a && typeof a === 'object' && (a as any).doctype === 'IT Help Desk Request' && Array.isArray((a as any).buttons);

// The ticket one of the bot's short messages is about ('' when none), and whether it asks for an answer.
export const ticketNumber = (body: string | null | undefined) => /\bIT-HDR-\d+-\d+\b/.exec(body || '')?.[0] || '';
export const ticketAsks = (body: string) => /^(💬|⏸)/u.test(body);

export const newTicketId = () => `tk${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

// What the bootstrap sent: the buttons show only with the flag and a chat to show them in.
export function readItTickets(raw: any): ItTickets | null {
  if (!raw || typeof raw.conversationId !== 'string' || !raw.conversationId) return null;
  const list = (v: any) => (Array.isArray(v) ? v.filter((x: any) => typeof x === 'string' && x) : []);
  const categories = list(raw.categories);
  const priorities = list(raw.priorities);
  if (!categories.length || !priorities.length) return null;
  return {conversationId: raw.conversationId, categories, priorities};
}

async function ask(args: Record<string, any>, timeout = 30_000) {
  const sid = currentSession()?.sid;
  if (!sid) throw new Error('Sign in to Messenger.');
  return (await erpCall('durar_it_ticket', args, sid, timeout)).message;
}

export async function listTickets(scope: 'open' | 'solved'): Promise<TicketList> {
  const r = await ask({action: 'list', scope});
  return {manager: !!r.manager, technicians: r.technicians || [], tickets: r.tickets || []};
}
export const getTicket = async (name: string): Promise<Ticket> => (await ask({action: 'get', name})).ticket;
export const findPeople = async (q: string): Promise<TicketPerson[]> => (await ask({action: 'people', q})).people;

// The same clientId again (a retry after a dropped connection) gets the same ticket back, never a second one.
export const sendTicket = async (r: NewTicket): Promise<Ticket> =>
  (
    await ask(
      {
        action: 'submit',
        client_id: r.clientId,
        subject: r.subject.trim(),
        category: r.category,
        priority: r.priority,
        details: r.details.trim(),
        ...(r.employee ? {employee: r.employee} : {}),
        ...(r.photo ? {image: r.photo.base64, image_name: r.photo.name} : {}),
      },
      60_000,
    )
  ).ticket;

// One step on a ticket. Null: done, and the ticket is no longer this person's to see (it went to someone else).
export const ticketStep = async (name: string, action: TicketAction, clientId: string, extra: {note?: string; user?: string} = {}): Promise<Ticket | null> =>
  (await ask({action, name, client_id: clientId, ...extra})).ticket;
