import {Platform} from 'react-native';
import {seal, unseal} from './box';
import {kv} from './kvStore';
import RNBlobUtil from 'react-native-blob-util';
import {clearAvatars} from './avatarCache';
import type {Conversation, FileInfo, Message, Person, Poll} from './types';

// What survives on the phone between app starts, per employee:
// - the outgoing queue: every message sent but not yet accepted by the server
// - drafts, one per chat
// - a cache of the chat list and each chat's messages (up to 1,000), so chats open offline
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
// sealed: the text is sealed already (the chat cache seals first to know its stored size).
// Never rejects: true once the phone has it, false when it couldn't be saved (a full store).
function write(key: string, value: string | null, sealed = false): Promise<boolean> {
  const next = (chains.get(key) || Promise.resolve())
    .catch(() => {})
    .then(() =>
      value === null
        ? kv.removeItem(key)
        : (sealed ? Promise.resolve(value) : seal(value)).then(text =>
            kv.setItem(key, text),
          ),
    );
  chains.set(key, next);
  return next.then(
    () => true,
    () => {
      console.warn('Messenger could not save to the phone.');
      return false;
    },
  );
}
async function read<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await unseal(await kv.getItem(key));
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

// The chat list as saved, before each chat's messages are read (createChatCache load's onList).
export type SavedList = {conversations: Conversation[]; people: Person[]};
type Cached = {
  conversations: Conversation[];
  people: Person[];
  threads: string[];
  // Per chat: the panel's change number its saved copy is whole up to (every change up to it
  // is in the copy). Missing (older versions, a copy never written from a live list): 0.
  upTo?: Record<string, number>;
};
// One chunk of a chat's saved messages, as the chat's manifest lists it: the time of its
// first and last message (so a message is found without reading every chunk) and how many
// bytes it takes on the phone (sealed), for the store's budget.
type ChunkEntry = {id: string; first: string; last: string; size?: number};
type SavedChat = {
  chunks: ChunkEntry[]; // oldest first
  // Chunks whose messages are held in memory: the newest one (and the first one the last
  // save wrote), so a save rarely reads the phone. Others are read when needed.
  have: Map<string, Message[]>;
  // Still the single record of app versions before chunks: written in chunks by the next save.
  legacy?: boolean;
  // The saved copy can't be trusted as older history (a full reset catch-up, or a copy from
  // before chunks, which older versions didn't keep up to date while the chat was stale): the
  // first save of the chat's live list replaces every chunk with it. Kept in the manifest, so
  // an app stopped before that save still knows.
  replace?: boolean;
  // The next chunk id: ids only go up, so a chunk laid out anew never takes the id of one an
  // older manifest may still name.
  next?: number;
  // The manifest record needs writing.
  dirty?: boolean;
};
// Up to 300 chats keep up to 1,000 messages each, in chunks of 100. On Android builds up to 1.4
// the store is AsyncStorage: one SQLite file with a size cap, shared with the outgoing queue,
// drafts and everything else: builds before versionCode 4 have 6 MB (AsyncStorage_db_size_in_MB
// came with 4), later ones 50 MB (android/gradle.properties). A full store makes every write fail,
// the outgoing queue's too, so the chat cache stops well short of it (3.5 MB and 30 MB of stored
// bytes), the quietest chats losing their oldest chunks first. Builds with Messenger's own SQLite
// file (kvStore.ts) have no such cap, but keep the same 30 MB budget, so the phone's copy (and
// how long a start takes to read it) stays as it was. iPhone has no cap: the counts only.
// Files waiting to be sent (up to the 200 MB file limit) are never in the store: they are copied
// to the app's documents (keepFile) and the queue keeps only their path.
export function androidSmallStore() {
  if (Platform.OS !== 'android') return false;
  try {
    return !require('./nativeCalls').androidBuild4;
  } catch {
    return true;
  }
}
const CHUNK = 100;
const SAVED_CHATS = 300;
const SAVED_MESSAGES = 1000;
const MAX_CHUNKS = Math.ceil(SAVED_MESSAGES / CHUNK);
// Saved chunks a search reads in one trip to the store (about 30 KB each).
const SEARCH_READS = 8;
export const SMALL_STORE_BUDGET = 3_500_000;
export const LARGE_STORE_BUDGET = 30_000_000;
export function storeBudget() {
  if (Platform.OS !== 'android') return Infinity;
  return androidSmallStore() ? SMALL_STORE_BUDGET : LARGE_STORE_BUDGET;
}
// The bytes a stored text takes (UTF-8, as SQLite keeps it): Arabic takes 2 per letter, an
// emoji 4. Sealed text is plain ASCII, one byte a character.
export function utf8Bytes(text: string) {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4; // a pair: one character outside the basic plane
        i++;
      } else n += 3;
    } else n += 3;
  }
  return n;
}
// Runs fn over the items, at most `size` at a time, keeping their order in the answers: at
// start, opening saved records is a native call each, so they go several at once.
async function inPool<T, R>(items: readonly T[], fn: (item: T) => Promise<R>, size = 8) {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({length: Math.min(size, items.length)}, worker));
  return out;
}
// A short fingerprint of what a record holds: the same text is not written again.
function fingerprint(text: string) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return `${text.length}:${h >>> 0}`;
}
const settledOf = (list: Message[]) => list.filter(m => !m.pending && !m.failed && !m.seeded);
const lastOf = <T,>(list: T[]) => list[list.length - 1];
const timeOf = (at?: string | null) => {
  const t = +new Date(at || 0);
  return Number.isFinite(t) ? t : 0;
};
const lastAt = (c?: Conversation) => timeOf(c?.last?.at);
// A saved list of messages as read back: anything that isn't one is left out.
function messagesOf(value: unknown): Message[] | null {
  if (!Array.isArray(value)) return null;
  const list = value.filter(
    m => m && typeof m.id === 'string' && typeof m.createdAt === 'string',
  ) as Message[];
  return list.length ? list : null;
}

// What a save of the chat cache is given. threads: the loaded chats; null for one not at its
// live end (older history, or stale), whose saved copy stays as it is. chats: the chat list
// may have changed since the last save. people: the names the saved chats need. seq: the
// panel's newest change number applied when the save was asked for (chats saved from their live
// list are whole up to it); writeSeq: it is also written, after the chats.
type SaveInput = {
  convs: Map<string, Conversation>;
  threads: Map<string, Message[] | null>;
  chats: boolean;
  people: (users: Set<string>) => Person[];
  seq?: number;
  writeSeq?: boolean;
};

// The chats and their messages saved on the phone, per employee:
// - messenger.<user>.chats: the chat list, the names it needs, and which chats have messages
//   saved (busiest first);
// - messenger.<user>.thread.<id>: a chat's manifest, {chunks: [{id, first, last, size}]},
//   oldest chunk first;
// - messenger.<user>.thread.<id>.<chunk>: up to 100 settled messages, oldest first.
// A save writes only the records that changed: a new message rewrites the newest chunk (and
// the manifest); a full newest chunk starts a new one; past 1,000 messages the oldest chunk
// goes. At start only each chat's newest chunk is read (load); older ones are read when the
// chat is scrolled back (loadOlder), and changes to them are written where they are (patch).
// Every operation runs one after another, so the manifests in memory always match the phone.
export function createChatCache(user: string, budget = storeBudget()) {
  const seen = new Map<string, Message[]>(); // chat -> the list last saved (or loaded)
  const prints = new Map<string, string>(); // record -> fingerprint of what it holds
  const sizes = new Map<string, number>(); // chats record and manifests -> stored bytes
  const chats = new Map<string, SavedChat>();
  let saved: string[] = []; // the chats whose messages are on the phone, busiest first
  const threadKey = prefix(user) + THREAD;
  const manifestRecord = (id: string) => THREAD + id;
  const chunkRecord = (id: string, chunk: string) => `${THREAD}${id}.${chunk}`;
  const keyOf = (record: string) => prefix(user) + record;

  let queue: Promise<unknown> = Promise.resolve();
  // Changes to messages the chat doesn't hold in memory, waiting for their turn in the queue
  // (see change). null once their job starts or another job is queued after it.
  let pending: {changes: [string, Message, boolean][]; done: Promise<void>} | null = null;
  // Closed (signing out): every operation after it does nothing (fallback), also one queued
  // before but not started yet, so nothing is written once the employee's records are wiped.
  let closed = false;
  function run<T>(fn: () => Promise<T>, fallback?: T): Promise<T> {
    pending = null; // a change asked for after this job comes after it (see change)
    const next = queue.then(() => (closed ? (fallback as T) : fn()));
    queue = next.catch(() => {});
    return next;
  }
  // Signing out: no more writes; resolves once the one running (and its writes) finished.
  function close(): Promise<void> {
    closed = true;
    return queue.then(() => {});
  }
  const manifestText = (chat: SavedChat) =>
    JSON.stringify({
      chunks: chat.chunks,
      ...(chat.next !== undefined ? {next: chat.next} : {}),
      ...(chat.replace ? {replace: true} : {}),
    });
  // Per chat: the change number its saved copy is whole up to (see Cached.upTo). Raised only
  // by a save that wrote, or found already saved, the chat's live list; never by reset, a
  // legacy rewrite or a patch.
  const stamps = new Map<string, number>();
  // The stamps as the chats record on the phone holds them ('' before it was read or written;
  // NOT_SAVED: its last write failed, so the next save writes it again).
  let stampsSaved = '';
  const NOT_SAVED = '\u0000';
  const stampText = (ids: string[], of = (id: string) => stamps.get(id) || 0) =>
    ids.map(id => `${id}:${of(id)}`).join(' ');
  // A save that asked for the change number to be written couldn't (a write failed): the next
  // save that works writes it.
  let seqOwed = false;
  function remove(record: string) {
    prints.delete(record);
    sizes.delete(record);
    return write(keyOf(record), null);
  }
  // Chats dropped from the phone because a write of theirs failed, whose records couldn't all
  // be removed either: the records still there. While any is left no change number is written
  // (the phone could keep text older than it, an edit or a deletion missing). A chat leaves
  // once its records are removed (tried again by every save), a save writes its whole layout
  // anew, or it is cleared or gone.
  const unsettled = new Map<string, Set<string>>();
  async function settle(id: string, left: Set<string>) {
    const done = await Promise.all([...left].map(record => remove(record)));
    [...left].forEach((record, i) => done[i] && left.delete(record));
    if (left.size) unsettled.set(id, left);
    else unsettled.delete(id);
  }
  // A chat whose write failed (a chunk, its manifest, a patch): the phone's copy may now be
  // older than the change number about to be saved, and the chat may not be saved again soon
  // (stale, or showing older history). It leaves the phone at once (its manifest and every
  // chunk) and is forgotten here: it loads from the panel. records: every record it may have.
  function forget(id: string, records: Iterable<string>) {
    const chat = chats.get(id);
    const left = new Set(unsettled.get(id) || []);
    left.add(manifestRecord(id));
    if (chat && !chat.legacy) for (const e of chat.chunks) left.add(chunkRecord(id, e.id));
    for (const record of records) left.add(record);
    chats.delete(id);
    stamps.delete(id);
    seen.delete(id);
    return settle(id, left);
  }
  // A chunk and every older one leave the phone (the rest stays one unbroken stretch of the
  // chat): that history loads from the server, and the manifest is written again by the next
  // save.
  function loseFrom(id: string, chat: SavedChat, entry: ChunkEntry) {
    const at = chat.chunks.indexOf(entry);
    for (const gone of chat.chunks.splice(0, at + 1)) {
      chat.have.delete(gone.id);
      remove(chunkRecord(id, gone.id));
    }
    chat.dirty = true;
  }
  // A chunk's messages: held, or read from the phone. One that can't be read goes, with every
  // older one.
  async function contentOf(id: string, chat: SavedChat, index: number, keep = true) {
    const entry = chat.chunks[index];
    if (!entry) return null;
    const held = chat.have.get(entry.id);
    if (held) return held;
    const record = chunkRecord(id, entry.id);
    let list: Message[] | null = null;
    try {
      const text = await unseal(await kv.getItem(keyOf(record)));
      list = text ? messagesOf(JSON.parse(text)) : null;
      if (list && text) prints.set(record, fingerprint(text));
    } catch {
      list = null;
    }
    if (!list) {
      loseFrom(id, chat, entry);
      return null;
    }
    if (keep) chat.have.set(entry.id, list);
    return list;
  }

  // onList: called with the chat list as soon as its own record is read, before each chat's
  // newest chunk (one read and one unseal per chat), so the list can show at once.
  function load(onList?: (list: SavedList) => void) {
    return run(async () => {
      let raw: string | null;
      let list: Cached | null;
      try {
        const stored = await kv.getItem(prefix(user) + CHATS);
        raw = await unseal(stored);
        list = raw ? (JSON.parse(raw) as Cached) : null;
        if (stored) sizes.set(CHATS, utf8Bytes(stored));
      } catch {
        return null; // unreadable (an older app version): start from the server
      }
      if (!raw || !list?.conversations) {
        run(cleanUp);
        return null;
      }
      try {
        onList?.({conversations: list.conversations, people: list.people || []});
      } catch {
        /* the caller's; the messages still load */
      }
      // A read that failed (the store busy, a native error): what wasn't read isn't known to be
      // unwanted, so nothing is cleaned up or removed this start.
      let readFailed = false;
      prints.set(CHATS, fingerprint(raw));
      const ids = (Array.isArray(list.threads) ? list.threads : []).filter(
        id => typeof id === 'string',
      );
      let manifests: readonly (readonly [string, string | null])[] = [];
      try {
        manifests = await kv.multiGet(ids.map(id => threadKey + id));
      } catch {
        readFailed = true; // the chat list alone
      }
      // Opened several at a time (each is a native call).
      const opened = await inPool(manifests, ([, stored]) =>
        unseal(stored).catch(() => {
          readFailed = true;
          return null;
        }),
      );
      for (const [n, [key, stored]] of manifests.entries()) {
        const id = key.slice(threadKey.length);
        const text = opened[n];
        let value: any;
        try {
          value = text ? JSON.parse(text) : null;
        } catch {
          continue; // that chat loads from the server
        }
        if (!text || !stored) continue;
        sizes.set(manifestRecord(id), utf8Bytes(stored));
        prints.set(manifestRecord(id), fingerprint(text));
        if (Array.isArray(value)) {
          // Saved before chunks: the latest messages in one record, read as one chunk. Older
          // versions didn't update it while the chat was stale (an edit, a deletion for
          // everyone), so it is never kept as older history: the chat's live list replaces it.
          const messages = messagesOf(value);
          if (!messages) continue;
          chats.set(id, {
            chunks: [
              {id: '0', first: messages[0].createdAt, last: lastOf(messages).createdAt},
            ],
            have: new Map([['0', messages]]),
            legacy: true,
            replace: true,
            next: 1,
          });
          continue;
        }
        const entries = (Array.isArray(value?.chunks) ? value.chunks : [])
          .filter(
            (e: any) =>
              e &&
              typeof e.id === 'string' &&
              typeof e.first === 'string' &&
              typeof e.last === 'string',
          )
          .map((e: any) => ({
            id: e.id,
            first: e.first,
            last: e.last,
            ...(typeof e.size === 'number' ? {size: e.size} : {}),
          })) as ChunkEntry[];
        const next =
          typeof value?.next === 'number' && Number.isSafeInteger(value.next) && value.next > 0
            ? value.next
            : undefined;
        if (entries.length)
          chats.set(id, {
            chunks: entries,
            have: new Map(),
            ...(next !== undefined ? {next} : {}),
            ...(value?.replace === true ? {replace: true} : {}),
          });
      }
      // Each chat's newest chunk, all in one read.
      const newest = [...chats]
        .filter(([, chat]) => !chat.legacy)
        .map(([id, chat]) => chunkRecord(id, lastOf(chat.chunks).id));
      let pairs: readonly (readonly [string, string | null])[] = [];
      let newestRead = true;
      try {
        pairs = await kv.multiGet(newest.map(keyOf));
      } catch {
        newestRead = false; // those chats load from the server; their chunks stay
        readFailed = true;
      }
      const read = new Map(pairs.map(([key, value]) => [key, value] as const));
      const texts = new Map<string, string | null>();
      await inPool(newest, async record => {
        texts.set(
          record,
          await unseal(read.get(keyOf(record)) ?? null).catch(() => {
            readFailed = true;
            return null;
          }),
        );
      });
      for (const [id, chat] of chats) {
        if (chat.legacy || !newestRead) continue;
        const entry = lastOf(chat.chunks);
        const record = chunkRecord(id, entry.id);
        let messages: Message[] | null = null;
        try {
          const text = texts.get(record) ?? null;
          messages = text ? messagesOf(JSON.parse(text)) : null;
          if (messages && text) prints.set(record, fingerprint(text));
        } catch {
          messages = null;
        }
        if (messages) chat.have.set(entry.id, messages);
        else {
          // Unreadable: it goes (those messages load from the server); the older chunks stay.
          chat.chunks.pop();
          remove(record);
          chat.dirty = true;
        }
      }
      const threads = new Map<string, Message[]>();
      for (const id of ids) {
        const chat = chats.get(id);
        if (!chat) continue;
        if (!chat.chunks.length) {
          chats.delete(id);
          continue;
        }
        const messages = chat.have.get(lastOf(chat.chunks).id);
        if (!messages || chat.dirty) continue; // its newest chunk was lost: from the server
        threads.set(id, messages);
        seen.set(id, messages);
      }
      saved = ids.filter(id => chats.has(id));
      const upTo = new Map<string, number>();
      for (const id of saved) {
        // A copy from before chunks has no stamp (0), whatever the record says.
        if (chats.get(id)?.legacy) continue;
        const n = (list.upTo as any)?.[id];
        if (typeof n === 'number' && Number.isSafeInteger(n) && n > 0) upTo.set(id, n);
      }
      for (const [id, n] of upTo) stamps.set(id, n);
      stampsSaved = stampText(saved);
      if (!readFailed) run(cleanUp);
      return {
        conversations: list.conversations,
        people: list.people || [],
        threads,
        // Per chat: the change number its saved copy is whole up to (0 when missing).
        upTo,
      };
    }, null);
  }
  // What the saved chats take on the phone (stored bytes, as the budget counts them) and how
  // many chats have messages saved, from the sizes kept in memory: nothing is read. Chunks
  // saved before sizes were kept count as 0 until they are written again.
  function usage() {
    return run(async () => {
      let bytes = sizes.get(CHATS) || 0;
      for (const [id, chat] of chats) {
        bytes += sizes.get(manifestRecord(id)) || 0;
        for (const e of chat.chunks) bytes += e.size || 0;
      }
      return {bytes, chats: chats.size};
    }, {bytes: 0, chats: 0});
  }
  // Records of chats no longer listed, and chunks no manifest names (older versions, or an app
  // stopped halfway through a save), go.
  async function cleanUp() {
    try {
      const wanted = new Set<string>();
      for (const [id, chat] of chats) {
        wanted.add(threadKey + id);
        if (!chat.legacy)
          for (const e of chat.chunks) wanted.add(keyOf(chunkRecord(id, e.id)));
      }
      const old = (await kv.getAllKeys()).filter(
        k => k.startsWith(threadKey) && !wanted.has(k),
      );
      if (old.length) await kv.multiRemove(old);
    } catch {
      /* best effort */
    }
  }

  // Saves what changed (see SaveInput). Never rejects: what couldn't be saved is saved by a
  // later save.
  function save(input: SaveInput) {
    return run(async () => {
      const onPhone = new Map<string, SavedChat | null>();
      const progress = {writing: false, laidOut: new Map<string, Message[]>()};
      try {
        await saveNow(input, onPhone, progress);
      } catch {
        // Stopped before writing (a seal refused): the chats it changed in memory are put back
        // as the phone has them, and the ones whose live list it was laying out leave the
        // phone, as when a write fails (their copy there may be older than the change number
        // a later save writes). The change number waits for a save that works.
        if (!progress.writing) {
          for (const [id, old] of onPhone) {
            if (old) chats.set(id, old);
            else chats.delete(id);
          }
          for (const id of progress.laidOut.keys()) await forget(id, []);
        }
        if (input.writeSeq) seqOwed = true;
        stampsSaved = NOT_SAVED;
      }
    });
  }
  async function saveNow(
    input: SaveInput,
    // Chats as the phone holds them before this save changed them (null: not saved before),
    // put back when their writes fail, so what is in memory still matches the phone.
    onPhone: Map<string, SavedChat | null>,
    // writing: the writes began. laidOut: the lists laid out, marked saved (seen) once their
    // writes worked.
    progress: {writing: boolean; laidOut: Map<string, Message[]>},
  ) {
    const {convs, threads} = input;
    // What this save writes: record -> text (null: removed), and the sealed text once sealed.
    const plan = new Map<string, string | null>();
    const sealed = new Map<string, string>();
    const planned = new Map<string, ChunkEntry>(); // chunk record -> its manifest entry
    // Chats whose saved copy is their live list after this save: whole up to input.seq.
    const live = new Set<string>();
    const {laidOut} = progress;
    const keepOld = (id: string) => {
      if (onPhone.has(id)) return;
      const chat = chats.get(id);
      onPhone.set(
        id,
        chat ? {...chat, chunks: chat.chunks.slice(), have: new Map(chat.have)} : null,
      );
    };
    const put = (record: string, text: string | null) => {
      if (text !== null && prints.get(record) === fingerprint(text)) {
        plan.delete(record);
        sealed.delete(record);
        return;
      }
      if (plan.has(record) && plan.get(record) === text) return;
      plan.set(record, text);
      sealed.delete(record);
    };
    const dropChat = (id: string) => {
      const chat = chats.get(id);
      if (!chat) return;
      keepOld(id);
      if (!chat.legacy) for (const e of chat.chunks) put(chunkRecord(id, e.id), null);
      put(manifestRecord(id), null);
      sizes.delete(manifestRecord(id));
      chats.delete(id);
      stamps.delete(id);
    };

    // A chat's settled messages laid out in chunks. When the list reaches into the newest
    // saved chunk (one unbroken stretch), it replaces the saved messages from where it starts
    // and the older chunks stay; otherwise (a gap that can't be proven filled, or a saved copy
    // that can't be trusted: replace) it replaces them all, in chunks with new ids.
    // current: the list is the chat's live end (not a legacy copy being rewritten as it is);
    // only that clears replace.
    async function relayout(id: string, list: Message[], current = true) {
      const messages = settledOf(list);
      keepOld(id);
      let chat = chats.get(id);
      if (!chat) {
        chat = {chunks: [], have: new Map()};
        chats.set(id, chat);
      }
      let from = 0; // the first chunk replaced; those before it stay as they are
      let before: Message[] = []; // that chunk's messages older than the list
      // The list joins the saved messages: the chunks it rewrites keep their ids. Otherwise
      // every chunk goes and the new ones take ids never used in this chat, so a manifest left
      // from before (an app stopped halfway) never names a chunk holding other messages.
      let merged = false;
      if (chat.chunks.length && !chat.replace && messages.length) {
        const newest = await contentOf(id, chat, chat.chunks.length - 1);
        const ids = new Set((newest || []).map(m => m.id));
        if (newest && messages.some(m => ids.has(m.id))) {
          const start = timeOf(messages[0].createdAt);
          let b = chat.chunks.findIndex(e => timeOf(e.last) >= start);
          if (b < 0) b = chat.chunks.length - 1;
          const entry = chat.chunks[b];
          const content = await contentOf(id, chat, b);
          if (content) {
            merged = true;
            from = chat.chunks.indexOf(entry);
            const p = content.findIndex(m => m.id === messages[0].id);
            const listed = new Set(messages.map(m => m.id));
            before =
              p >= 0
                ? content.slice(0, p)
                : content.filter(m => timeOf(m.createdAt) <= start && !listed.has(m.id));
          }
        }
      }
      let next = chat.next ?? 0;
      for (const e of chat.chunks) next = Math.max(next, (parseInt(e.id, 36) || 0) + 1);
      const replaced = chat.chunks.slice(from);
      const kept = chat.chunks.slice(0, from);
      const sequence = before.concat(messages);
      let parts: Message[][] = [];
      for (let i = 0; i < sequence.length; i += CHUNK) parts.push(sequence.slice(i, i + CHUNK));
      // Past 1,000 messages the oldest chunks go.
      let over = kept.length + parts.length - MAX_CHUNKS;
      while (over > 0 && kept.length) {
        const e = kept.shift()!;
        chat.have.delete(e.id);
        put(chunkRecord(id, e.id), null);
        over--;
      }
      if (over > 0) {
        // The oldest parts go, with the chunks they would have been written into.
        parts = parts.slice(over);
        if (merged)
          for (const e of replaced.splice(0, Math.min(over, replaced.length))) {
            chat.have.delete(e.id);
            if (!chat.legacy) put(chunkRecord(id, e.id), null);
          }
      }
      const texts = parts.map(part => JSON.stringify(part));
      // A chunk laid out anew keeps its id only when the list joins the saved messages, or
      // when it holds exactly what that chunk holds already (nothing to write).
      const entries = parts.map((part, i) => {
        const old =
          replaced[i] &&
          (merged ||
            (!chat!.legacy &&
              prints.get(chunkRecord(id, replaced[i].id)) === fingerprint(texts[i])))
            ? replaced[i]
            : undefined;
        return {
          id: old?.id ?? (next++).toString(36),
          first: part[0].createdAt,
          last: lastOf(part).createdAt,
          ...(old?.size !== undefined ? {size: old.size} : {}),
        };
      });
      const keep = new Set(entries.map(e => e.id));
      for (const e of replaced)
        if (!keep.has(e.id) && !chat.legacy) put(chunkRecord(id, e.id), null);
      const have = new Map<string, Message[]>();
      parts.forEach((part, i) => {
        const record = chunkRecord(id, entries[i].id);
        if (i === 0 || i === parts.length - 1) have.set(entries[i].id, part);
        planned.set(record, entries[i]);
        put(record, texts[i]);
      });
      chat.have = have;
      chat.chunks = kept.concat(entries);
      chat.next = next;
      chat.legacy = false;
      // A legacy copy rewritten as it is stays untrusted until the live list replaces it.
      if (current) {
        chat.replace = false;
        live.add(id);
      }
      chat.dirty = true;
    }

    // The busiest chats: only the loaded ones are sorted, each by a time read once. Chats
    // that are gone (left, removed, deleted) are not among them: their messages go.
    const busiest = [...new Set([...threads.keys(), ...chats.keys()])]
      .filter(id => convs.has(id) && (threads.get(id) || chats.has(id)))
      .map(id => [id, lastAt(convs.get(id))] as const)
      .sort((a, b) => b[1] - a[1])
      .slice(0, SAVED_CHATS)
      .map(([id]) => id);
    for (const id of busiest) {
      const list = threads.get(id);
      const chat = chats.get(id);
      if (list && seen.get(id) !== list) {
        laidOut.set(id, list);
        await relayout(id, list);
      } else if (chat?.legacy) await relayout(id, chat.have.get('0') || [], false);
      // The live list (store.tsx passes null for one that isn't), saved already as it is.
      else if (list && chat && !chat.replace) live.add(id);
    }
    // Chats no longer among the busiest, or with nothing left: their messages leave the phone.
    const top = new Set(busiest);
    for (const [id, chat] of [...chats])
      if (!top.has(id) || !chat.chunks.length) {
        dropChat(id);
        if (!top.has(id)) seen.delete(id);
      }
    let recent = busiest.filter(id => chats.has(id));

    async function sealPlanned() {
      for (const [record, text] of plan) {
        if (text === null || sealed.has(record)) continue;
        const stored = await seal(text);
        sealed.set(record, stored);
        const entry = planned.get(record);
        if (entry) entry.size = utf8Bytes(stored);
        else sizes.set(record, utf8Bytes(stored));
      }
    }
    function planManifests() {
      for (const id of recent) {
        const chat = chats.get(id)!;
        if (chat.dirty) put(manifestRecord(id), manifestText(chat));
      }
    }
    // A chat's stamp as this save writes it: input.seq for the chats in `live` (those whose
    // writes then fail leave it before the chat list is written).
    const stampOf = (id: string) =>
      live.has(id) && typeof input.seq === 'number' ? input.seq : stamps.get(id) || 0;
    function planChats() {
      const stamped = stampText(recent, stampOf);
      if (!input.chats && recent.join(' ') === saved.join(' ') && stamped === stampsSaved) {
        plan.delete(CHATS);
        sealed.delete(CHATS);
        return;
      }
      const known = new Set<string>([user]);
      for (const c of convs.values()) {
        if (c.peer) known.add(c.peer);
        if (c.last) known.add(c.last.sender);
      }
      for (const id of recent)
        for (const m of threads.get(id) || seen.get(id) || []) known.add(m.sender);
      put(
        CHATS,
        JSON.stringify({
          conversations: [...convs.values()],
          people: input.people(known),
          threads: recent,
          upTo: Object.fromEntries(recent.map(id => [id, stampOf(id)])),
        }),
      );
    }
    const total = () => {
      let n = sizes.get(CHATS) || 0;
      for (const [id, chat] of chats) {
        n += sizes.get(manifestRecord(id)) || 0;
        for (const e of chat.chunks) n += e.size || 0;
      }
      return n;
    };
    // Over the store's budget: the quietest chats lose their oldest chunks first, then whole
    // quiet chats go. The outgoing queue and drafts are never touched.
    function trim() {
      const quiet = [...recent].sort(
        (a, b) => lastAt(convs.get(a)) - lastAt(convs.get(b)),
      );
      for (const id of quiet) {
        const chat = chats.get(id)!;
        while (chat.chunks.length > 1 && total() > budget) {
          keepOld(id);
          const e = chat.chunks.shift()!;
          chat.have.delete(e.id);
          planned.delete(chunkRecord(id, e.id));
          put(chunkRecord(id, e.id), null);
          chat.dirty = true;
        }
      }
      for (const id of quiet) {
        if (total() <= budget) break;
        dropChat(id); // seen stays: it is saved again only once it changes
      }
      recent = recent.filter(id => chats.has(id));
    }
    for (let pass = 0; ; pass++) {
      await sealPlanned(); // chunks first: the manifests carry their sizes
      planManifests();
      await sealPlanned();
      planChats();
      await sealPlanned();
      if (!Number.isFinite(budget) || pass >= 3 || total() <= budget) break;
      trim();
    }

    // Chunks first, then manifests, then the chat list, then the change number, each once the
    // writes before it are on the phone: an app stopped halfway never has a manifest naming a
    // chunk that isn't there yet (cleanUp removes unnamed chunks), nor a stamp or a number
    // newer than the chats it covers.
    // A chat whose chunk or manifest couldn't be written (a full store) leaves the phone in this
    // same save (forget): its manifest and every chunk are removed and it loads from the panel.
    // When even that fails it is unsettled, and no change number is written until it is gone.
    // Any other failure, and the change number waits for a save that works.
    const chatOf = (record: string) => {
      const rest = record.slice(THREAD.length);
      const dot = rest.indexOf('.');
      return dot < 0 ? rest : rest.slice(0, dot);
    };
    const isChunk = (record: string) => record.slice(THREAD.length).includes('.');
    const failed = new Set<string>();
    let ok = true;
    const issue = (records: string[]) =>
      Promise.all(
        records.map(async record => {
          const text = plan.get(record)!;
          if (text === null) {
            // A record that stays is harmless: nothing names it (cleanUp removes it).
            if (!(await remove(record))) ok = false;
            return;
          }
          if (await write(keyOf(record), sealed.get(record)!, true)) {
            prints.set(record, fingerprint(text));
            return;
          }
          ok = false;
          prints.delete(record);
          if (record !== CHATS) failed.add(chatOf(record));
        }),
      );
    progress.writing = true;
    const records = [...plan.keys()].filter(record => record !== CHATS);
    const chunkWrite = (record: string) => isChunk(record) && plan.get(record) !== null;
    await issue(records.filter(chunkWrite));
    await issue(records.filter(record => !chunkWrite(record) && !failed.has(chatOf(record))));
    // Unsettled chats: gone, or written anew whole by this save, they leave; otherwise their
    // records are removed again.
    for (const [id, left] of [...unsettled]) {
      if (failed.has(id)) continue; // forgotten again below
      if (!convs.has(id) || laidOut.has(id)) unsettled.delete(id);
      else await settle(id, left);
    }
    for (const id of failed) {
      live.delete(id);
      laidOut.delete(id);
      const records = [...plan.keys()].filter(r => r !== CHATS && chatOf(r) === id);
      const old = onPhone.get(id);
      if (old && !old.legacy) for (const e of old.chunks) records.push(chunkRecord(id, e.id));
      await forget(id, records);
    }
    if (failed.size) recent = recent.filter(id => chats.has(id));
    for (const id of recent) if (!failed.has(id)) chats.get(id)!.dirty = false;
    for (const [id, list] of laidOut) seen.set(id, list);
    if (failed.size) {
      // The chat list again, without the stamps of the chats that failed.
      planChats();
      await sealPlanned();
    }
    saved = recent;
    if (plan.has(CHATS)) {
      await issue([CHATS]);
      stampsSaved = prints.has(CHATS) ? stampText(recent, stampOf) : NOT_SAVED;
    }
    if (typeof input.seq === 'number')
      for (const id of live) if (chats.has(id)) stamps.set(id, input.seq);
    if ((input.writeSeq || seqOwed) && typeof input.seq === 'number') {
      if (ok && !unsettled.size && (await saveSeq(user, input.seq))) seqOwed = false;
      else seqOwed = true;
    }
  }

  // Older messages of a chat from the phone: those before `before` (a message id; `at` its
  // time finds its chunk at once), and the chunk before when that is only a few. [] when the
  // phone has nothing older (then the server is asked).
  function loadOlder(id: string, before: string, at?: string): Promise<Message[]> {
    return run(async () => {
      const chat = chats.get(id);
      if (!chat) return [];
      const t = at ? timeOf(at) : null;
      for (let i = chat.chunks.length - 1; i >= 0; i--) {
        const e = chat.chunks[i];
        if (t !== null && (t < timeOf(e.first) || t > timeOf(e.last))) continue;
        const list = await contentOf(id, chat, i, false);
        if (!list) return [];
        const j = list.findIndex(m => m.id === before);
        if (j < 0) continue;
        let out = list.slice(0, j);
        const index = chat.chunks.indexOf(e);
        if (out.length < CHUNK / 2 && index > 0) {
          const previous = await contentOf(id, chat, index - 1, false);
          if (previous) out = previous.concat(out);
        }
        return out;
      }
      return [];
    }, [] as Message[]).catch(() => [] as Message[]);
  }

  // The saved messages around one (a search hit, a quote) when it is in the phone's copy of the
  // chat: its chunk with the one before and the one after, oldest first. With `at` (its time)
  // only the chunk whose range holds that time is read (then its neighbours); without it every
  // chunk may be read, newest first, so callers give it only when offline. [] when the phone
  // doesn't have the message. Read-only and outside the write queue (a save never waits for
  // it): it reads what the manifest listed when it started and changes nothing.
  async function around(id: string, messageId: string, at?: string): Promise<Message[]> {
    try {
      const chat = chats.get(id);
      if (!chat || chat.legacy) {
        const only = chat?.have.get('0');
        return only && only.some(m => m.id === messageId) ? only : [];
      }
      const chunks = chat.chunks.slice();
      const read = async (i: number): Promise<Message[] | null> => {
        const e = chunks[i];
        if (!e) return null;
        const held = chat.have.get(e.id);
        if (held) return held;
        try {
          const text = await unseal(await kv.getItem(keyOf(chunkRecord(id, e.id))));
          return text ? messagesOf(JSON.parse(text)) : null;
        } catch {
          return null;
        }
      };
      const t = at ? timeOf(at) : null;
      for (let i = chunks.length - 1; i >= 0; i--) {
        if (t !== null && (t < timeOf(chunks[i].first) || t > timeOf(chunks[i].last))) continue;
        const list = await read(i);
        if (!list || !list.some(m => m.id === messageId)) continue;
        const before = i > 0 ? await read(i - 1) : null;
        const after = i < chunks.length - 1 ? await read(i + 1) : null;
        // A save may lay the chunks out anew while they are read: a message read twice shows once.
        const ids = new Set<string>();
        return [...(before || []), ...list, ...(after || [])].filter(
          m => !ids.has(m.id) && !!ids.add(m.id),
        );
      }
    } catch {
      /* unreadable: the server is asked */
    }
    return [];
  }

  // A change to a message the chat doesn't hold in memory (an edit, a reaction, a deletion of
  // older history): written into the saved chunk that has it, and only that one. A message
  // deleted for everyone stays as its deleted form. Nothing happens when it isn't saved.
  function patch(conversationId: string, message: Message): Promise<void> {
    return change(conversationId, message, false);
  }
  // A message deleted for me (hidden on this phone): taken out of the saved chunk that has it,
  // and only that one, by the same rules as patch.
  function unsave(conversationId: string, message: Message): Promise<void> {
    return change(conversationId, message, true);
  }
  // Changes asked for while the queue is busy (a catch-up full of edits, reactions and
  // deletions) wait together and are applied together: each chunk is read, sealed and written
  // once, however many of its messages changed. A job queued after them (a save, a drop) closes
  // the batch, so a later change still comes after that job, in the order asked.
  function change(conversationId: string, message: Message, removal: boolean): Promise<void> {
    if (!message?.id) return Promise.resolve();
    if (pending) {
      pending.changes.push([conversationId, message, removal]);
      return pending.done;
    }
    const batch = {changes: [[conversationId, message, removal]] as [string, Message, boolean][], done: Promise.resolve()};
    batch.done = run(async () => {
      if (pending === batch) pending = null;
      const byChat = new Map<string, [Message, boolean][]>();
      for (const [id, m, removal] of batch.changes) byChat.set(id, [...(byChat.get(id) || []), [m, removal]]);
      for (const [id, list] of byChat) await changeChat(id, list).catch(() => {});
    }).catch(() => {});
    pending = batch;
    return batch.done;
  }
  async function changeChat(conversationId: string, changes: [Message, boolean][]) {
    const chat = chats.get(conversationId);
    if (!chat) return;
    // First every change, in the order asked, on the chunks' lists; then each chunk changed is
    // written once.
    const touched = new Map<ChunkEntry, Message[]>();
    apply: for (const [message, removal] of changes) {
      const t = timeOf(message.createdAt);
      for (let i = chat.chunks.length - 1; i >= 0; i--) {
        const e = chat.chunks[i];
        if (t < timeOf(e.first) || t > timeOf(e.last)) continue;
        const list = touched.get(e) ?? (await contentOf(conversationId, chat, i, false));
        if (!list) break apply; // unreadable: it went, with the older chunks
        const j = list.findIndex(m => m.id === message.id);
        if (j < 0) continue;
        const old = list[j];
        const next: Message = {...old, ...message};
        if (!('translation' in message) && message.editedAt && message.editedAt !== old.editedAt)
          delete next.translation;
        const updated = list.slice();
        if (removal) updated.splice(j, 1);
        else updated[j] = next;
        touched.set(e, updated);
        break;
      }
    }
    for (const [e, updated] of touched) {
      if (chats.get(conversationId) !== chat || !chat.chunks.includes(e)) continue;
      if (chat.have.has(e.id)) chat.have.set(e.id, updated);
      if (chat.legacy) continue; // the next save writes it, in chunks
      if (!updated.length) {
        await emptied(conversationId, chat, e);
        continue;
      }
      const record = chunkRecord(conversationId, e.id);
      const text = JSON.stringify(updated);
      if (prints.get(record) === fingerprint(text)) continue;
      const stored = await seal(text).catch(() => null);
      if (stored === null || !(await write(keyOf(record), stored, true))) {
        // Not written (a full store): the phone's copy would keep the old text after the
        // change number moves on. The chat leaves the phone (it loads from the panel), and
        // its list is laid out anew by the next save that has it.
        await forget(conversationId, []);
        return;
      }
      prints.set(record, fingerprint(text));
      if (e.size !== utf8Bytes(stored)) {
        e.size = utf8Bytes(stored);
        chat.dirty = true; // the manifest's size, with the next save
      }
    }
  }
  // A chunk left with no messages: the manifest without it is written first, then the chunk
  // goes (an app stopped between them leaves only a chunk nothing names: cleanUp removes it).
  // A chat left with no chunks goes. When the manifest can't be written the chat leaves the
  // phone, as when a patch fails.
  async function emptied(id: string, chat: SavedChat, entry: ChunkEntry) {
    const record = chunkRecord(id, entry.id);
    chat.chunks = chat.chunks.filter(e => e !== entry);
    chat.have.delete(entry.id);
    if (!chat.chunks.length) {
      await dropNow(id);
      await remove(record);
      return;
    }
    const text = manifestText(chat);
    const stored = await seal(text).catch(() => null);
    if (stored === null || !(await write(keyOf(manifestRecord(id)), stored, true))) {
      await forget(id, [record]);
      return;
    }
    prints.set(manifestRecord(id), fingerprint(text));
    sizes.set(manifestRecord(id), utf8Bytes(stored));
    chat.dirty = false;
    await remove(record);
  }

  // A chat cleared: everything saved for it goes now; what the panel gives next is saved.
  function drop(id: string): Promise<void> {
    return run(() => dropNow(id));
  }
  async function dropNow(id: string) {
    const chat = chats.get(id);
    seen.delete(id);
    stamps.delete(id);
    // Cleared: it leaves the unsettled ones (what is left of it goes now, best effort).
    const left = unsettled.get(id);
    unsettled.delete(id);
    const writes: Promise<unknown>[] = [...(left || [])].map(record => remove(record));
    if (chat) {
      chats.delete(id);
      writes.push(remove(manifestRecord(id)));
      if (!chat.legacy) for (const e of chat.chunks) writes.push(remove(chunkRecord(id, e.id)));
    }
    await Promise.all(writes);
  }
  // The chat was cleared (on another device) at `at`: when the phone holds messages from then
  // or before, everything saved for it goes (it loads again from the panel). true when it went.
  function clearTo(id: string, at: string): Promise<boolean> {
    return run(async () => {
      const chat = chats.get(id);
      const first = chat?.chunks[0]?.first;
      if (!chat || !first || timeOf(first) > timeOf(at)) return false;
      await dropNow(id);
      return true;
    }, false).catch(() => false);
  }
  // The full catch-up after a reset (the panel's change log couldn't bring this phone up to
  // date): saved history may hold edits and deletions this phone never heard of. Each chat
  // keeps only its newest chunk (what shows until it reloads), and its next save replaces that
  // with what the panel gives.
  function reset(ids?: string[]): Promise<void> {
    return run(async () => {
      const writes: Promise<unknown>[] = [];
      for (const [id, chat] of chats) {
        if (ids && !ids.includes(id)) continue;
        chat.replace = true;
        chat.dirty = true; // the manifest keeps replace, in case the app stops before the reload
        stamps.set(id, 0); // what is kept can't be trusted as whole any more
        if (chat.legacy || chat.chunks.length < 2) continue;
        for (const e of chat.chunks.slice(0, -1)) {
          chat.have.delete(e.id);
          writes.push(remove(chunkRecord(id, e.id)));
        }
        chat.chunks = chat.chunks.slice(-1);
        chat.dirty = true;
      }
      await Promise.all(writes);
    });
  }

  // Every saved message, a chunk at a time (newest chunk first in each chat, busiest chat
  // first), read from the phone: for searching all chats (or just chat `only`). Saved chunks
  // are read SEARCH_READS at a time, in one trip to the store; it holds at most that many.
  function allMessages(only?: string, cancelled?: () => boolean): AsyncIterable<Message[]> {
    const jobs: [string, string][] = [];
    for (const id of [...new Set([...saved, ...chats.keys()])]) {
      if (only && id !== only) continue;
      const chat = chats.get(id);
      if (!chat) continue;
      for (let i = chat.chunks.length - 1; i >= 0; i--) jobs.push([id, chat.chunks[i].id]);
    }
    let k = 0;
    const ready: Message[][] = [];
    const iterator: AsyncIterator<Message[]> = {
      async next() {
        for (;;) {
          // A stale search stops here: nothing more is read or given for it.
          if (cancelled?.()) {
            k = jobs.length;
            ready.length = 0;
          }
          if (ready.length) return {value: ready.shift()!, done: false};
          if (k >= jobs.length) return {value: undefined, done: true};
          const held = chats.get(jobs[k][0])?.have.get(jobs[k][1]);
          if (held) {
            k++;
            return {value: held, done: false};
          }
          // The chunks next in line, up to SEARCH_READS saved ones read in one trip; those held
          // keep their place among them.
          const slots: (Message[] | number)[] = [];
          const keys: string[] = [];
          while (k < jobs.length && keys.length < SEARCH_READS) {
            const [id, chunk] = jobs[k++];
            const chat = chats.get(id);
            const inMemory = chat?.have.get(chunk);
            if (inMemory) slots.push(inMemory);
            else if (chat && !chat.legacy) {
              slots.push(keys.length);
              keys.push(keyOf(chunkRecord(id, chunk)));
            }
          }
          const lists: (Message[] | null)[] = keys.map(() => null);
          try {
            const pairs = keys.length ? await kv.multiGet(keys) : [];
            for (let i = 0; i < pairs.length; i++) {
              try {
                const text = await unseal(pairs[i][1]);
                lists[i] = text ? messagesOf(JSON.parse(text)) : null;
              } catch {
                /* unreadable: skipped */
              }
            }
          } catch {
            /* unreadable: skipped */
          }
          for (const slot of slots) {
            const list = typeof slot === 'number' ? lists[slot] : slot;
            if (list) ready.push(list);
          }
        }
      },
    };
    // Babel's for-await falls back to "@@asyncIterator" where the engine has no such symbol.
    const iterable: any = {};
    iterable[typeof Symbol.asyncIterator === 'symbol' ? Symbol.asyncIterator : '@@asyncIterator'] =
      () => iterator;
    return iterable as AsyncIterable<Message[]>;
  }

  return {load, save, loadOlder, around, patch, unsave, drop, clearTo, reset, allMessages, close, usage};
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

// Opens the chat store early (and, the first time on a new build, moves the saved chats into it),
// so Messenger's first reads don't wait for it.
export const warmChatStore = () => kv.backend().catch(() => undefined);

// Signing out of Messenger on purpose removes the employee's chats from the phone.
export async function wipe(user: string) {
  // A write already started (sealing takes a moment) lands first, then goes with the rest.
  await Promise.all(
    [...chains].filter(([key]) => key.startsWith(prefix(user))).map(([, p]) => p.catch(() => {})),
  );
  try {
    // Every record under the employee's prefix, in the chat store and in AsyncStorage (kvStore.ts).
    await kv.wipePrefix(prefix(user));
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
// The panel failing on its side (a 5xx) reaches the app through the ERP relay as this message (status 417).
export const relayedServerError = (error: any) =>
  /^The ERPNext operation could not be completed\.?$/.test(String(error?.message || '').trim());
export function transient(error: any) {
  if (relayedServerError(error)) return true;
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
