import type {Conversation, Message, Person} from './types';
import {ASSISTANT, FORMS_BOT, REQUESTS_BOT, STATEMENTS_BOT, TICKETS_BOT} from './config';
import {formatDate, formatTime, joinNames, t} from './i18n';

export const clock = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60));
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm.padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
};
export const time = (at: string) =>
  formatTime(new Date(at), {hour: 'numeric', minute: '2-digit'});
export function dayLabel(at: string) {
  const d = new Date(at);
  const today = new Date();
  const days = Math.round(
    (+new Date(today.toDateString()) - +new Date(d.toDateString())) /
      86_400_000,
  );
  if (days === 0) return t('today');
  if (days === 1) return t('yesterday');
  if (days < 7) return formatDate(d, {weekday: 'long'});
  return formatDate(d, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}
export const listTime = (at: string) =>
  new Date().toDateString() === new Date(at).toDateString()
    ? time(at)
    : dayLabel(at);
export const fileSize = (n: number) =>
  n < 1024
    ? `${n} B`
    : n < 1048576
    ? `${Math.round(n / 1024)} KB`
    : `${(n / 1048576).toFixed(1)} MB`;
export const initials = (name: string) =>
  String(name || '?')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map(w => w[0])
    .join('')
    .toUpperCase();
export const hue = (s: string) =>
  [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

export function personOf(people: Map<string, Person>, user: string): Person {
  if (user === ASSISTANT)
    return {user, name: t('assistant.name'), designation: t('assistant.role')};
  if (user === REQUESTS_BOT) return {user, name: t('gr.bot.name'), designation: t('gr.bot.role')};
  if (user === TICKETS_BOT) return {user, name: t('tk.bot.name'), designation: t('tk.bot.role')};
  if (user === STATEMENTS_BOT) return {user, name: t('soa.bot.name'), designation: t('soa.bot.role')};
  if (user === FORMS_BOT) return {user, name: t('df.bot.name'), designation: t('df.bot.role')};
  return people.get(user) || {user, name: nameFromUser(user)};
}
// Someone the phone knows nothing about yet: a readable name from their login
// ("omar.khan@dm.sa" -> "Omar Khan") rather than the raw address.
export function nameFromUser(user: string) {
  const words = String(user || '')
    .split('@')[0]
    .split(/[._\-\s]+/)
    .filter(Boolean);
  return (
    words.map(w => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ') ||
    String(user || '?')
  );
}
// How often each first name, and each first-two-names, occurs among the people the phone
// knows. Worked out once per people map, and again only when it grows (the directory
// arriving), so every chat row can ask cheaply.
const nameCounts = new WeakMap<
  Map<string, Person>,
  {size: number; first: Map<string, number>; pair: Map<string, number>}
>();
const PARTICLE = /^(bin|ibn|bint|binti|al|el|abu|abd|abdul)$/i;
function nameWords(name: string) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  // "Mohammed bin Salman": the next name is "bin Salman", not "bin".
  const next =
    words.length > 2 && PARTICLE.test(words[1])
      ? `${words[1]} ${words[2]}`
      : words[1] || '';
  return {words, first: words[0] || '', next};
}
function countsOf(people: Map<string, Person>) {
  const known = nameCounts.get(people);
  if (known && known.size === people.size) return known;
  const first = new Map<string, number>();
  const pair = new Map<string, number>();
  for (const p of people.values()) {
    const w = nameWords(p.name);
    if (!w.first) continue;
    const f = w.first.toLowerCase();
    first.set(f, (first.get(f) || 0) + 1);
    if (w.next) {
      const two = `${f} ${w.next.toLowerCase()}`;
      pair.set(two, (pair.get(two) || 0) + 1);
    }
  }
  const counts = {size: people.size, first, pair};
  nameCounts.set(people, counts);
  return counts;
}
// The name a group shows for someone: the first name, unless another person the phone
// knows has it too (two Mohammeds), then with the next name, or the last when that is
// shared as well ("Mohammed Ali", "Mohammed Hassan").
export function shortName(people: Map<string, Person>, user: string) {
  const name = personOf(people, user).name;
  const w = nameWords(name);
  if (w.words.length < 2) return name.trim() || name;
  const {first, pair} = countsOf(people);
  if ((first.get(w.first.toLowerCase()) || 0) < 2) return w.first;
  const two = `${w.first} ${w.next}`;
  const last = w.words[w.words.length - 1];
  if ((pair.get(two.toLowerCase()) || 0) < 2 || two.endsWith(` ${last}`))
    return two;
  return `${w.first} ${last}`;
}
export const convTitle = (c: Conversation, people: Map<string, Person>) =>
  c.kind === 'group'
    ? c.title
    : c.peer
    ? personOf(people, c.peer).name
    : t('notes.title');
export const muted = (c: Conversation) =>
  !!c.mutedUntil && new Date(c.mutedUntil) > new Date();
export const online = (p?: Person) =>
  !!p?.lastSeenAt && Date.now() - new Date(p.lastSeenAt).getTime() < 70_000;
export function lastSeen(p: Person) {
  if (online(p)) return t('online');
  if (!p.lastSeenAt) return p.designation || p.department || '';
  return t('last.seen', {when: `${dayLabel(p.lastSeenAt)} ${time(p.lastSeenAt)}`});
}

export function pinEntry(m: Message) {
  try {
    const e = JSON.parse(m.body);
    return e.event === 'pinned' && typeof e.messageId === 'string'
      ? (e as {messageId: string})
      : null;
  } catch {
    return null;
  }
}
export function callEntry(m: Message) {
  try {
    const e = JSON.parse(m.body);
    return e.event === 'call'
      ? (e as {video: boolean; reason: string; seconds: number})
      : null;
  } catch {
    return null;
  }
}
export function systemText(
  m: Pick<Message, 'body' | 'sender'>,
  me: string,
  people: Map<string, Person>,
) {
  let e: any = {};
  try {
    e = JSON.parse(m.body);
  } catch {
    /* unknown event */
  }
  const name = (u: string) => (u === me ? t('you') : personOf(people, u).name);
  const who = name(m.sender);
  const mine = m.sender === me;
  const targets: string[] = Array.isArray(e.users) ? e.users : [];
  const users = joinNames(targets.map(name));
  // Arabic says "you did" and "added you" with their own words, not with a name.
  const onlyMe = !mine && targets.length === 1 && targets[0] === me;
  const title = String(e.title ?? '');
  switch (e.event) {
    case 'created':
      return mine ? t('sys.created.you', {title}) : t('sys.created', {who, title});
    case 'renamed':
      return mine ? t('sys.renamed.you', {title}) : t('sys.renamed', {who, title});
    case 'added':
      return mine
        ? t('sys.added.you', {users})
        : onlyMe
        ? t('sys.added.me', {who})
        : t('sys.added', {who, users});
    case 'removed':
      return mine
        ? t('sys.removed.you', {users})
        : onlyMe
        ? t('sys.removed.me', {who})
        : t('sys.removed', {who, users});
    case 'left':
      return mine ? t('sys.left.you') : t('sys.left', {who});
    case 'pinned':
      return mine ? t('sys.pinned.you') : t('sys.pinned', {who});
    case 'call': {
      const kind = e.video ? t('call.video') : t('call.voice');
      if (e.reason === 'completed') return `${kind} · ${clock(e.seconds)}`;
      if (m.sender === me)
        return `${kind} · ${
          e.reason === 'declined'
            ? t('call.declined')
            : e.busy
            ? t('call.busy')
            : t('call.no.answer')
        }`;
      return e.video
        ? t('call.missed.video.from', {who})
        : t('call.missed.voice.from', {who});
    }
    default:
      return '';
  }
}
const plain = (text?: string) =>
  String(text || '')
    .replace(/(^|[^\p{L}\p{N}*])\*\*(?=\S)([^\n]*?[^\s*])\*\*(?![\p{L}\p{N}*])/gu, '$1$2')
    .replace(/(^|[\s(])([*_~])([^*_~\n]+)\2(?=$|[\s).,!?])/g, '$1$3')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\s+/g, ' ');
export function preview(
  c: Conversation,
  me: string,
  people: Map<string, Person>,
) {
  const l = c.last;
  // An empty Durar Assistant chat (the panel opens one for everyone) says what to type there.
  if (!l)
    return c.kind === 'group'
      ? t('group.created')
      : c.peer === ASSISTANT
      ? t('assistant.status')
      : c.peer === REQUESTS_BOT
      ? t('gr.bot.status')
      : c.peer === TICKETS_BOT
      ? t('tk.bot.status')
      : c.peer === STATEMENTS_BOT
      ? t('soa.bot.status')
      : c.peer === FORMS_BOT
      ? t('df.bot.status')
      : '';
  if (l.kind === 'system')
    return systemText({body: l.body || '', sender: l.sender}, me, people);
  if (l.deleted) return t('message.deleted');
  // A photo, video or file sent with a caption shows the caption, as in WhatsApp.
  const caption = plain(l.body).trim();
  const label =
    l.kind === 'image' && l.sticker
      ? t('preview.sticker')
      : l.kind === 'image'
      ? `📷 ${caption || t('photo')}`
      : l.kind === 'voice'
      ? t('preview.voice')
      : l.kind === 'file' && VIDEO.test(l.file || '')
      ? `🎥 ${caption || t('video')}`
      : l.kind === 'file'
      ? `📄 ${caption || l.file || t('file')}`
      : l.kind === 'poll'
      ? t('preview.poll', {q: plain(l.body)})
      : l.kind === 'location'
      ? t('preview.location')
      : // An air ticket card's text is long: its first line says what it is.
      (l.body || '').startsWith('✈️')
      ? plain((l.body || '').split('\n')[0])
      : plain(l.body);
  const who =
    c.kind === 'group' && l.sender !== me
      ? `${shortName(people, l.sender)}: `
      : '';
  return who + label;
}
const VIDEO = /\.(mp4|mov|m4v|3gp|webm|mkv|avi)$/i;

// The chat list.
export type ChatFilter = 'all' | 'unread' | 'groups';
export const chatMatches = (c: Conversation, filter: ChatFilter) =>
  filter === 'unread'
    ? !!c.unread || !!c.markedUnread
    : filter === 'groups'
    ? c.kind === 'group'
    : true;
// "typing…" in a direct chat; in a group, who.
export function typingText(
  users: string[],
  people: Map<string, Person>,
  group: boolean,
) {
  if (!users.length) return '';
  if (!group) return t('typing');
  const first = (u: string) => shortName(people, u);
  if (users.length === 1) return t('typing.one', {name: first(users[0])});
  if (users.length === 2)
    return t('typing.two', {a: first(users[0]), b: first(users[1])});
  return t('typing.many', {n: users.length});
}
// Ticks beside the preview when the last message is mine, as in WhatsApp.
export function lastTicks(c: Conversation, me: string) {
  const l = c.last;
  if (!l || l.sender !== me || l.kind === 'system' || l.deleted) return null;
  const at = new Date(l.at);
  if (c.othersReadAt && new Date(c.othersReadAt) >= at) return 'read';
  if (c.othersDeliveredAt && new Date(c.othersDeliveredAt) >= at)
    return 'delivered';
  return 'sent';
}
// A group call rings as the group and who is calling ("Sales Team · Omar Khan").
export const groupCaller = (group: string, caller: string) =>
  group.trim() ? `${group.trim()} · ${caller}` : caller;

// One tick sent, two delivered, blue read.
export function ticks(
  m: Message,
  c?: Conversation,
): 'pending' | 'failed' | 'sent' | 'delivered' | 'read' | null {
  if (m.kind === 'system' || m.deleted) return null;
  if (m.failed) return 'failed';
  if (m.pending) return 'pending';
  const at = new Date(m.createdAt);
  if (c?.othersReadAt && new Date(c.othersReadAt) >= at) return 'read';
  if (c?.othersDeliveredAt && new Date(c.othersDeliveredAt) >= at)
    return 'delivered';
  return 'sent';
}
// A message's permanent id from this phone: time, a counter (unique even within one
// millisecond) and randomness (unique across phones).
let counter = 0;
export const uid = () => {
  counter = (counter + 1) % 1_679_616;
  return `${Date.now().toString(36)}${counter
    .toString(36)
    .padStart(4, '0')}${Math.random().toString(36).slice(2)}${Math.random()
    .toString(36)
    .slice(2)}`
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 32);
};
