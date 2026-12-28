import {ASSISTANT, FORMS_BOT, REQUESTS_BOT, STATEMENTS_BOT, TICKETS_BOT} from './config';
import type {Conversation} from './types';

// The Services tab (ServicesList): this person's chats with the bots, so nobody has to search for them. The
// panel names the bots (bootstrap `bots`), so a new one shows without an app update; until it answers (or
// from an older panel) the two everyone has.
export const DEFAULT_BOTS: string[] = [REQUESTS_BOT, ASSISTANT];

export function readBots(raw: unknown): string[] {
  const bots = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string' && !!x) : [];
  return bots.length ? bots : DEFAULT_BOTS;
}

// General requests first, then DM Forms, Statements, IT support, then Durar Assistant, then the others in the panel's order. Archived ones too:
// archiving a chat tidies the Chats list, not this one.
export function serviceChats(convs: Iterable<Conversation>, bots: string[]): Conversation[] {
  const order = [...new Set([REQUESTS_BOT, FORMS_BOT, STATEMENTS_BOT, TICKETS_BOT, ASSISTANT, ...bots])];
  return [...convs]
    .filter(c => c.kind === 'direct' && !!c.peer && bots.includes(c.peer))
    .sort((a, b) => order.indexOf(a.peer!) - order.indexOf(b.peer!));
}

export const servicesUnread = (chats: Conversation[]) => chats.reduce((n, c) => n + (c.unread || 0), 0);
