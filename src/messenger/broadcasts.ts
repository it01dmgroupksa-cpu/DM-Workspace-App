// Broadcast lists, as in WhatsApp: my saved lists of recipients (the panel's lib/messenger/broadcasts.ts).
// A message sent to a list arrives in each recipient's own direct chat with me, as an ordinary message;
// they never see the list or each other, and a reply comes back to that chat only. Here: the lists, each
// list's sends (each once, with how many have it and have read it), and the sends still on their way.
import {relay, uploadBroadcastFile, withStatus} from './api';
import {preview, uid} from './format';
import type {Conversation, Message, MessageLocation, Person} from './types';

export type BroadcastList = {
  id: string;
  name: string;
  members: string[];
  createdAt: string;
  lastSentAt: string | null;
  last: {kind: string; body: string; sticker: boolean; at: string} | null;
};
export type BroadcastSend = {
  messageId: string;
  clientId: string;
  at: string;
  // Recipients it went to, who have it on a device, and who read it.
  sent: number;
  delivered: number;
  read: number;
  message: Message;
};
export type BroadcastFile = {
  uri: string;
  name: string;
  mime: string;
  size: number;
  voice?: boolean;
  original?: boolean;
  compressed?: boolean;
};
// What one send carries (the panel's broadcasts.send, without listId and clientId).
export type BroadcastInput = {
  body?: string;
  poll?: {question: string; options: string[]; multiple: boolean};
  location?: MessageLocation;
  sticker?: boolean;
  companySticker?: string;
  // A file goes up first (uploadBroadcastFile), then is sent by its id.
  file?: BroadcastFile;
  // Shown while a company sticker waits (its picture in the tray).
  preview?: string;
};
// A send on its way, or refused: shown at the bottom of the list's screen until the panel has it.
export type PendingSend = {
  clientId: string;
  listId: string;
  createdAt: string;
  input: BroadcastInput;
  fileId?: string;
  progress?: number;
  failed?: boolean;
  error?: string;
};

const lists = new Map<string, BroadcastList>();
const sends = new Map<string, {items: BroadcastSend[]; more: boolean}>();
let pending: PendingSend[] = [];
const listeners = new Set<() => void>();
const changed = () => listeners.forEach(fn => fn());
export function onBroadcasts(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export const knownLists = () =>
  [...lists.values()].sort((a, b) =>
    (b.lastSentAt || b.createdAt).localeCompare(a.lastSentAt || a.createdAt),
  );
export const knownList = (id: string) => lists.get(id) || null;
export const knownSends = (id: string) => sends.get(id) || null;
export const pendingFor = (id: string) => pending.filter(p => p.listId === id);

type People = Map<string, Person> & {set: (user: string, p: Person) => unknown};
function keepPeople(people: People, found?: Record<string, Person>) {
  for (const p of Object.values(found || {}))
    people.set(p.user, {...people.get(p.user), ...p});
}

export async function loadLists(people: People) {
  const result = await relay<{lists: BroadcastList[]; people: Record<string, Person>}>('broadcasts.list');
  keepPeople(people, result.people);
  lists.clear();
  for (const l of result.lists) lists.set(l.id, l);
  changed();
  return knownLists();
}
export async function createList(people: People, name: string, users: string[]) {
  const result = await relay<{list: BroadcastList; people: Record<string, Person>}>('broadcasts.create', {name, users});
  keepPeople(people, result.people);
  lists.set(result.list.id, result.list);
  changed();
  return result.list;
}
// users is always the whole list (the panel replaces it).
export async function updateList(people: People, listId: string, change: {name?: string; users: string[]}) {
  const result = await relay<{list: BroadcastList; people: Record<string, Person>}>('broadcasts.update', {listId, ...change});
  keepPeople(people, result.people);
  lists.set(result.list.id, result.list);
  changed();
  return result.list;
}
export async function deleteList(listId: string) {
  await relay('broadcasts.delete', {listId});
  lists.delete(listId);
  sends.delete(listId);
  pending = pending.filter(p => p.listId !== listId);
  changed();
}
// The newest sends, or (older) the page before the oldest one shown.
export async function loadSends(listId: string, older = false) {
  const known = sends.get(listId);
  const before = older && known?.items.length ? known.items[known.items.length - 1].at : undefined;
  const page = await relay<{list: BroadcastList; sends: BroadcastSend[]; more: boolean}>('broadcasts.messages', {
    listId,
    ...(before ? {before} : {}),
  });
  lists.set(listId, page.list);
  const items = before ? [...(known?.items || []), ...page.sends] : page.sends;
  sends.set(listId, {items, more: page.more});
  changed();
}

// Sends at once (no queue across restarts): a send that fails stays on screen with Retry, which sends it
// again with the same clientId, so nobody gets it twice.
export function sendBroadcast(listId: string, input: BroadcastInput, limitBytes: number) {
  if (input.file && input.file.size > limitBytes)
    throw withStatus(`${input.file.name} is larger than ${Math.floor(limitBytes / 1048576)} MB.`, 400);
  const item: PendingSend = {clientId: uid(), listId, createdAt: new Date().toISOString(), input};
  pending = [...pending, item];
  changed();
  run(item);
}
export function retrySend(clientId: string) {
  const item = pending.find(p => p.clientId === clientId);
  if (!item) return;
  item.failed = false;
  item.error = undefined;
  changed();
  run(item);
}
export function discardSend(clientId: string) {
  pending = pending.filter(p => p.clientId !== clientId);
  changed();
}
async function run(item: PendingSend) {
  try {
    // The sticker's preview stays on the phone: taken out of what is sent.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const {file, preview, ...input} = item.input;
    if (file && !item.fileId) {
      let last = 0;
      const uploaded = await uploadBroadcastFile(item.listId, file, fraction => {
        item.progress = fraction;
        if (fraction - last >= 0.05 || fraction === 1) {
          last = fraction;
          changed();
        }
      });
      item.fileId = uploaded.id;
    }
    await relay('broadcasts.send', {
      listId: item.listId,
      clientId: item.clientId,
      body: input.body || '',
      ...(input.poll ? {poll: input.poll} : {}),
      ...(input.location ? {location: input.location} : {}),
      ...(input.companySticker ? {companySticker: input.companySticker} : {}),
      ...(input.sticker ? {sticker: true} : {}),
      ...(item.fileId ? {fileId: item.fileId, voice: !!file?.voice} : {}),
    });
    pending = pending.filter(p => p !== item);
    // The panel's view of the list, with the new send and its counts.
    await loadSends(item.listId).catch(() => changed());
  } catch (error: any) {
    item.failed = true;
    item.error = error?.message;
    item.progress = undefined;
    changed();
  }
}

// A send on its way, shaped as a message, so the chat bubble can show it (pending, or failed with Retry).
export function pendingMessage(item: PendingSend, me: string): Message {
  const {file, poll, location, companySticker, preview, body} = item.input;
  return {
    id: 'local-' + item.clientId,
    clientId: item.clientId,
    conversationId: 'broadcast:' + item.listId,
    sender: me,
    kind: companySticker
      ? 'image'
      : file
      ? file.voice
        ? 'voice'
        : /^image\//.test(file.mime)
        ? 'image'
        : 'file'
      : poll
      ? 'poll'
      : location
      ? 'location'
      : 'text',
    sticker: !!item.input.sticker || !!companySticker,
    body: poll ? poll.question : body || '',
    poll: poll ? {multiple: poll.multiple, options: poll.options.map((text, id) => ({id, text})), votes: []} : null,
    location: location || null,
    createdAt: item.createdAt,
    reply: null,
    file: companySticker
      ? {name: 'Sticker', size: 0, mime: 'image/webp', url: preview}
      : file
      ? {name: file.name, size: file.size, mime: file.mime}
      : null,
    upload: file ? {uri: file.uri, name: file.name, mime: file.mime, size: file.size, voice: !!file.voice} : undefined,
    reactions: [],
    pending: !item.failed,
    failed: !!item.failed,
    error: item.error,
  };
}

// The list row's preview of the newest send, worded as the chat list words a chat's last message.
export function lastText(last: BroadcastList['last'], me: string, people: Map<string, Person>) {
  if (!last) return '';
  const c = {kind: 'direct', last: {id: '', sender: me, kind: last.kind, body: last.body, sticker: last.sticker, at: last.at}};
  return preview(c as unknown as Conversation, me, people);
}
