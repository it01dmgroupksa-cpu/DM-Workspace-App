import {Platform} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {seal, unseal} from './box';
import RNBlobUtil from 'react-native-blob-util';
import {clearAvatars} from './avatarCache';
import type {Conversation, FileInfo, Message, Person, Poll} from './types';

// What survives on the phone between app starts, per employee:
// - the outgoing queue: every message sent but not yet accepted by the server
// - drafts, one per chat
// - a cache of the chat list and recent messages, so chats open offline
// - the company directory (names, jobs, photo links), so names show at once on start
// - when the Calls tab was last looked at (its missed-calls badge)
// - the number of the panel's last change applied here (exact catch-up)
// The server stays the source of truth: the cache is replaced as soon as it answers.

export type OutItem = {
  clientId: string; // permanent: every retry uses it, and the server answers a repeat with the original message
  conversationId: string;
  createdAt: string;
  body: string;
  mentions?: string[];
  mentionAll?: boolean;
  replyTo?: {id: string; sender: string; body?: string; file?: string} | null;
  file?: {
    uri: string;
    name: string;
    mime: string;
    size: number;
    voice: boolean;
    original?: boolean; // sent as a document: kept at full quality
    compressed?: boolean; // a photo the phone already made smaller: the panel doesn't again
  };
  // A poll: sent through the same queue as a message, so it survives going offline.
  poll?: {question: string; options: string[]; multiple: boolean};
  // A sticker: the file is its picture; the panel makes the WebP. stickerId: a sticker made
  // from a photo on this phone, swapped for the panel's small WebP once sent.
  sticker?: boolean;
  stickerId?: string;
  // A location: sent through the same queue as a message (body is its address or coordinates).
  location?: {lat: number; lng: number; accuracy?: number; address?: string};
  // A company sticker: sent by its id (no upload); url is its picture while it waits.
  companySticker?: {id: string; url: string};
  // A forward: the panel copies that message (text, file, poll) into this chat. What it shows
  // while it waits comes from here; nothing is uploaded.
  forward?: {
    id: string;
    kind: Message['kind'];
    file?: FileInfo | null;
    sticker?: boolean;
    poll?: Poll | null;
  };
  fileId?: string; // uploaded already: a retry only sends the message
  uploadId?: string; // a resumable upload in progress: a retry or restart continues it
  state: 'queued' | 'failed';
  error?: string;
  attempts: number;
};

const prefix = (user: string) => `messenger.${user}.`;
const OUTBOX = 'outbox';
const DRAFTS = 'drafts';
const CHATS = 'chats';
const THREAD = 'thread.';
const DIRECTORY = 'directory';
const DIRECTORY_AT = 'directoryAt';
const CALLS_SEEN = 'callsSeenAt';
const SEQ = 'seq';

// Writes to one key never overlap, so a slow write can't overwrite a newer one.
const chains = new Map<string, Promise<unknown>>();
function write(key: string, value: string | null) {
  const next = (chains.get(key) || Promise.resolve())
    .catch(() => {})
    .then(() =>
      value === null
        ? AsyncStorage.removeItem(key)
        : seal(value).then(sealed => AsyncStorage.setItem(key, sealed)),
    );
  chains.set(key, next);
  return next.catch(() =>
    console.warn('Messenger could not save to the phone.'),
  );
}
async function read<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await unseal(await AsyncStorage.getItem(key));
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback; // unreadable (an older app version): start from the server
  }
}

export const loadOutbox = (user: string) =>
  read<OutItem[]>(prefix(user) + OUTBOX, []).then(list =>
    Array.isArray(list)
      ? list.filter(i => i?.clientId && i.conversationId)
      : [],
  );
export const saveOutbox = (user: string, items: OutItem[]) =>
  write(prefix(user) + OUTBOX, JSON.stringify(items));

export const loadDrafts = (user: string) =>
  read<Record<string, string>>(prefix(user) + DRAFTS, {});
export const saveDrafts = (user: string, drafts: Map<string, string>) =>
  write(prefix(user) + DRAFTS, JSON.stringify(Object.fromEntries(drafts)));

type Cached = {
  conversations: Conversation[];
  people: Person[];
  threads: string[];
};
// The 50 busiest chats keep their latest 80 messages: enough to read back and reply
// offline in the chats people use, without filling the phone. Android builds before
// versionCode 4 have a 6 MB store (AsyncStorage_db_size_in_MB came with 4), shared with the
// outgoing queue and drafts: they keep the earlier 25 x 40.
function androidSmallStore() {
  if (Platform.OS !== 'android') return false;
  try {
    return !require('./nativeCalls').androidBuild4;
  } catch {
    return true;
  }
}
const small = androidSmallStore();
const SAVED_CHATS = small ? 25 : 50;
const SAVED_MESSAGES = small ? 40 : 80;
// A short fingerprint of what a record holds: the same text is not written again.
function fingerprint(text: string) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return `${text.length}:${h >>> 0}`;
}
// A chat's latest sent messages, oldest first, read from the end of its list.
function latestSettled(list: Message[]) {
  const out: Message[] = [];
  for (let i = list.length - 1; i >= 0 && out.length < SAVED_MESSAGES; i--)
    if (!list[i].pending && !list[i].failed) out.push(list[i]);
  return out.reverse();
}
const lastAt = (c?: Conversation) => (c?.last?.at ? +new Date(c.last.at) : 0);

// The chats and recent messages saved on the phone (messenger.<user>.chats and
// messenger.<user>.thread.<id>, as before), written a record at a time: a save writes only
// the records that changed since the last one. A chat's messages count as changed only when
// its list was replaced (store.tsx replaces a thread's list on every change, never changes
// it in place), and even then nothing is written when the saved part reads the same (a
// message still sending isn't saved).
export function createChatCache(user: string) {
  const seen = new Map<string, Message[]>(); // chat -> the list last saved (or loaded)
  const prints = new Map<string, string>(); // record -> fingerprint of what it holds
  let saved: string[] = []; // the chats whose messages are on the phone, busiest first
  const threadKey = prefix(user) + THREAD;

  async function load() {
    let raw: string | null;
    let chats: Cached | null;
    try {
      raw = await unseal(await AsyncStorage.getItem(prefix(user) + CHATS));
      chats = raw ? (JSON.parse(raw) as Cached) : null;
    } catch {
      return null; // unreadable (an older app version): start from the server
    }
    if (!raw || !chats?.conversations) {
      dropOthers([]);
      return null;
    }
    prints.set(CHATS, fingerprint(raw));
    const ids = (Array.isArray(chats.threads) ? chats.threads : []).filter(
      id => typeof id === 'string',
    );
    const threads = new Map<string, Message[]>();
    let pairs: readonly (readonly [string, string | null])[] = [];
    try {
      pairs = await AsyncStorage.multiGet(ids.map(id => threadKey + id));
    } catch {
      /* the chat list alone */
    }
    for (const [key, stored] of pairs) {
      const text = await unseal(stored);
      if (!text) continue;
      try {
        const list = JSON.parse(text) as Message[];
        if (!Array.isArray(list) || !list.length) continue;
        const id = key.slice(threadKey.length);
        threads.set(id, list);
        seen.set(id, list);
        prints.set(THREAD + id, fingerprint(text));
      } catch {
        /* that chat loads from the server */
      }
    }
    saved = ids.filter(id => threads.has(id));
    dropOthers(ids);
    return {
      conversations: chats.conversations,
      people: chats.people || [],
      threads,
    };
  }
  // Messages saved for chats no longer listed (older versions left them behind) go.
  async function dropOthers(keep: string[]) {
    try {
      const wanted = new Set(keep.map(id => threadKey + id));
      const old = (await AsyncStorage.getAllKeys()).filter(
        k => k.startsWith(threadKey) && !wanted.has(k),
      );
      if (old.length) await AsyncStorage.multiRemove(old);
    } catch {
      /* best effort */
    }
  }

  // threads: the loaded chats; null for one showing older history (not at its live end),
  // whose saved copy stays as it is. chats: the chat list may have changed since the last
  // save. people: the names the saved chats need.
  function save(input: {
    convs: Map<string, Conversation>;
    threads: Map<string, Message[] | null>;
    chats: boolean;
    people: (users: Set<string>) => Person[];
  }) {
    const {convs, threads} = input;
    const writes: Promise<unknown>[] = [];
    const put = (record: string, text: string | null) => {
      const print = text === null ? null : fingerprint(text);
      if (print !== null && prints.get(record) === print) return;
      if (print === null) prints.delete(record);
      else prints.set(record, print);
      writes.push(write(prefix(user) + record, text));
    };
    // The busiest chats: only the loaded ones are sorted, each by a time read once.
    const onDisk = new Set(saved);
    const recent = [...threads]
      .filter(([id, list]) => list || onDisk.has(id))
      .map(([id]) => [id, lastAt(convs.get(id))] as const)
      .sort((a, b) => b[1] - a[1])
      .slice(0, SAVED_CHATS)
      .map(([id]) => id);
    for (const id of recent) {
      const list = threads.get(id);
      if (!list || seen.get(id) === list) continue;
      seen.set(id, list);
      put(THREAD + id, JSON.stringify(latestSettled(list)));
    }
    // Chats no longer among the busiest: their messages leave the phone.
    const keep = new Set(recent);
    for (const id of saved)
      if (!keep.has(id)) {
        seen.delete(id);
        put(THREAD + id, null);
      }
    const moved = recent.join(' ') !== saved.join(' ');
    saved = recent;
    if (input.chats || moved) {
      const known = new Set<string>([user]);
      for (const c of convs.values()) {
        if (c.peer) known.add(c.peer);
        if (c.last) known.add(c.last.sender);
      }
      for (const id of recent)
        for (const m of latestSettled(threads.get(id) || seen.get(id) || []))
          known.add(m.sender);
      put(
        CHATS,
        JSON.stringify({
          conversations: [...convs.values()],
          people: input.people(known),
          threads: recent,
        }),
      );
    }
    return Promise.all(writes);
  }
  return {load, save};
}
// The directory as the server last sent it: only what the lists show (no presence), and
// when it came (ms; 0 when unknown), so it is asked for again only when it is old.
export const loadDirectoryCache = (user: string) =>
  Promise.all([
    read<Person[]>(prefix(user) + DIRECTORY, []),
    read<number>(prefix(user) + DIRECTORY_AT, 0),
  ]).then(([list, at]) => ({
    people: Array.isArray(list) ? list.filter(p => p?.user && p.name) : [],
    at: typeof at === 'number' ? at : 0,
  }));
export const saveDirectoryCache = (user: string, list: Person[], at = Date.now()) =>
  Promise.all([
    write(
      prefix(user) + DIRECTORY,
      JSON.stringify(
        list.map(({user: u, employee, name, department, designation, image}) => ({
          user: u,
          employee,
          name,
          department,
          designation,
          image,
        })),
      ),
    ),
    write(prefix(user) + DIRECTORY_AT, JSON.stringify(at)),
  ]);

// When the Calls tab was last open (ms); null before the first time.
export const loadCallsSeen = (user: string) =>
  read<number | null>(prefix(user) + CALLS_SEEN, null).then(at =>
    typeof at === 'number' ? at : null,
  );
export const saveCallsSeen = (user: string, at: number) =>
  write(prefix(user) + CALLS_SEEN, JSON.stringify(at));

// The panel's number of the last change this phone applied (0: none yet), so a catch-up asks
// only for what came after it (changes.since, the stream's `after`).
export const loadSeq = (user: string) =>
  read<number>(prefix(user) + SEQ, 0).then(seq =>
    typeof seq === 'number' && Number.isSafeInteger(seq) && seq > 0 ? seq : 0,
  );
export const saveSeq = (user: string, seq: number) =>
  write(prefix(user) + SEQ, JSON.stringify(seq));

// Signing out of Messenger on purpose removes the employee's chats from the phone.
export async function wipe(user: string) {
  try {
    const keys = (await AsyncStorage.getAllKeys()).filter(k =>
      k.startsWith(prefix(user)),
    );
    await AsyncStorage.multiRemove(keys);
  } catch {
    /* best effort */
  }
  await RNBlobUtil.fs.unlink(outboxDir()).catch(() => {});
  await clearAvatars();
}

// A picked file lives in a cache folder the phone may clear; queued files are copied
// to the app's own documents until they're sent.
const outboxDir = () => `${RNBlobUtil.fs.dirs.DocumentDir}/messenger-outbox`;
const plain = (uri: string) =>
  decodeURIComponent(uri.replace(/^file:\/\//, ''));
export async function keepFile(
  clientId: string,
  file: NonNullable<OutItem['file']>,
) {
  try {
    const dir = outboxDir();
    if (!(await RNBlobUtil.fs.isDir(dir))) await RNBlobUtil.fs.mkdir(dir);
    const target = `${dir}/${clientId}-${file.name
      .replace(/[^\w.\-]+/g, '_')
      .slice(-80)}`;
    await RNBlobUtil.fs.cp(plain(file.uri), target);
    return {...file, uri: 'file://' + target};
  } catch {
    return file; // send from where it is
  }
}
export function dropFile(item: OutItem) {
  if (item.file?.uri.includes('/messenger-outbox/'))
    RNBlobUtil.fs.unlink(plain(item.file.uri)).catch(() => {});
}

// Worth retrying by itself: no network, a timeout, the server busy or restarting.
// Not worth it: the server refused this message (too long, not a member, too big).
export function transient(error: any) {
  const status = Number(error?.status ?? 0);
  if (status === 0 || status === 408 || status === 429 || status >= 500)
    return true;
  return /unavailable|try again|timed out|no connection|network|connection/i.test(
    String(error?.message || ''),
  );
}
// Exponential backoff with jitter: 1, 2, 4… up to 60 seconds, each 50–100% of that,
// so phones coming back together don't all retry at the same moment.
export const backoff = (attempt: number) =>
  Math.min(60_000, 1000 * 2 ** Math.min(attempt, 6)) *
  (0.5 + Math.random() * 0.5);
