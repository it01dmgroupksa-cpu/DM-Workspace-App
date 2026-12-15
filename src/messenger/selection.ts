// Selecting messages in a chat, as in WhatsApp: hold a message to select it, tap others to
// add them, then copy, forward or delete them together from the bar at the top.
import {ASSISTANT} from './config';
import {personOf} from './format';
import type {Message, Person} from './types';

// A message's key in the selection. My message on its way has a local id that changes once
// the panel confirms it; its clientId stays (the same key as its row in the chat).
export const selectionKey = (m: Message, me: string) =>
  m.clientId && m.sender === me ? 'c' + m.clientId : m.id;

// What can be selected: real messages. Not joins, call and pin notices (system), not
// deleted messages, and not the approval cards (they have their own buttons).
export function selectable(m: Message) {
  if (m.kind === 'system' || m.deleted) return false;
  if (m.sender === ASSISTANT && m.agent?.requestId) return false;
  if (m.approval?.doctype === 'Travel Request' || m.approval?.doctype === 'Fleet Alert Batch') return false;
  return true;
}

// Only on this phone so far (sending, or not sent).
export const unsent = (m: Message) => !!(m.pending || m.failed);

// Can go to another chat: on the server and not deleted.
export const forwardable = (m: Message) =>
  !unsent(m) && !m.deleted && m.kind !== 'system';

// Text to copy: the message, or a photo's or file's caption.
export const hasText = (m: Message) => !!m.body?.trim();

// Oldest first (the order they were written in), keeping the given order on equal times.
export function chronological(messages: Message[]) {
  return messages
    .map((m, i) => ({m, i, at: +new Date(m.createdAt)}))
    .sort((a, b) => a.at - b.at || a.i - b.i)
    .map(x => x.m);
}

const two = (n: number) => String(n).padStart(2, '0');
// "[05/12/2026, 14:30]" in this phone's time zone, as WhatsApp copies it.
export function stamp(at: string) {
  const d = new Date(at);
  return `[${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()}, ${two(
    d.getHours(),
  )}:${two(d.getMinutes())}]`;
}

// What Copy puts on the clipboard. One message: its text. Several: each with its time and
// sender, oldest first, one per line, as WhatsApp does. Messages without text are left out.
export function copyText(
  messages: Message[],
  people: Map<string, Person>,
) {
  if (messages.length === 1) return messages[0].body || '';
  return chronological(messages)
    .filter(hasText)
    .map(m => `${stamp(m.createdAt)} ${personOf(people, m.sender).name}: ${m.body}`)
    .join('\n');
}

// "Delete for everyone" is offered only when it can be done to every selected message:
// all mine, on the server, not deleted, still within the time the panel allows, and the
// chat not left.
export function canDeleteForEveryone(
  messages: Message[],
  me: string,
  deleteForAllHours: number,
  left: boolean,
  now = Date.now(),
) {
  return (
    !left &&
    messages.length > 0 &&
    messages.every(
      m =>
        m.sender === me &&
        !m.deleted &&
        !unsent(m) &&
        m.kind !== 'system' &&
        now - +new Date(m.createdAt) < deleteForAllHours * 3_600_000,
    )
  );
}

// Editing: my text message, or the caption of my photo or file (not a sticker), within the
// panel's edit time.
export const canEdit = (m: Message, me: string, editMinutes: number, now = Date.now()) =>
  m.sender === me &&
  (m.kind === 'text' || ((m.kind === 'image' || m.kind === 'file') && !m.sticker)) &&
  !m.deleted &&
  !unsent(m) &&
  now - +new Date(m.createdAt) < editMinutes * 60_000;
