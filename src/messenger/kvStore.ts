import {Platform} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {seal, unseal} from './box';

// Where Messenger's saved records live (outbox.ts: the outgoing queue, drafts, the chat list and
// the saved chats, the directory, the change number): a SQLite file of their own (expo-sqlite) in
// builds that have it (from the next APK / iOS build), AsyncStorage in every build before.
//
// Why SQLite, and not AsyncStorage or MMKV:
// - several writes that arrive together (a save's chunks, then its manifests) are committed in one
//   transaction with one disk sync, where AsyncStorage commits every record by itself, and the
//   reads asked together at start (drafts, queue, change number, chat list) are one query;
// - no size cap: Android's AsyncStorage is one SQLite file of at most 50 MB (6 MB before
//   versionCode 4) for everything the app keeps, and once full every write fails, the outgoing
//   queue's too; on iPhone it rewrites its manifest file on every write;
// - the data is plain key-value, which MMKV also fits, but MMKV maps the whole store into memory
//   (tens of MB of saved chats on a low-end phone) and rewrites the whole file to compact it;
//   SQLite reads only what is asked for, survives a crash mid-write (WAL, synchronous FULL), and
//   comes with the Expo SDK.
// The API is AsyncStorage's (the part outbox.ts uses), so how and in what order outbox.ts saves
// didn't change: its byte budgets, chunk order and crash safety work the same on either store.
//
// Moving in (absorb), on every start that opens SQLite: any Messenger record still in AsyncStorage
// (all of them the first time; later normally none: builds with this store have their own update
// runtime, app.config.js, so an update without this code can't reach them; a start that couldn't
// open SQLite writes to AsyncStorage though) is copied in, read back and compared inside the
// transaction, and only then removed from AsyncStorage. Two steps, so the first start doesn't keep
// Messenger (and its connection to the server) waiting long:
// 1. the sign-out notes and the small records that must never be lost (the outgoing queue,
//    drafts, the directory, …): when this fails the start keeps using AsyncStorage, untouched,
//    and the next start tries again;
// 2. the saved chats (chats, thread.*, seq), a copy of what the server has that can be large (on
//    iPhone it has no byte budget): given CACHE_MOVE_MS. When they take longer, or their move
//    fails, they are left out (removed from AsyncStorage) and reload from the server, as after a
//    sign-in; the start uses SQLite all the same, and no later start pays for them again.
// Running it again is harmless:
// - a user's saved chats (chats, thread.*, seq) only make sense together: when AsyncStorage has any
//   of them, that user's set is taken whole from it;
// - outgoing queues are joined by clientId (a repeat is answered with the original message);
// - drafts are joined (AsyncStorage's text wins for the same chat);
// - anything else: AsyncStorage's copy wins;
// - what was taken in already (the same text) is not taken in again when its removal failed;
// - a second JavaScript runtime of the app moving in at the same moment (unlikely: a background
//   task starts the app's own React host, so there is one runtime at a time): its write is waited
//   for (busy_timeout, longer than step 2 may hold it), and a saved chat it moved away while this
//   one looked makes step 2 look again once, so saved chats are never cleared for a copy that is
//   gone.

type Pair = readonly [string, string | null];
type Bind = string | number | null;

// The part of expo-sqlite's SQLiteDatabase used here (tests give a fake).
export type SqlDb = {
  execAsync(source: string): Promise<void>;
  runAsync(source: string, ...params: Bind[]): Promise<unknown>;
  getAllAsync<T>(source: string, ...params: Bind[]): Promise<T[]>;
  withTransactionAsync(task: () => Promise<void>): Promise<void>;
};
// The part of AsyncStorage used here.
export type AsyncStorageLike = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  multiGet(keys: readonly string[]): Promise<readonly Pair[]>;
  multiRemove(keys: readonly string[]): Promise<void>;
  getAllKeys(): Promise<readonly string[]>;
};
export type KvBackend = 'sqlite' | 'async-storage';
type Store = {
  name: KvBackend;
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  multiGet(keys: readonly string[]): Promise<readonly Pair[]>;
  multiRemove(keys: readonly string[]): Promise<void>;
  getAllKeys(): Promise<readonly string[]>;
  removePrefix(prefix: string): Promise<void>;
};
export type KvDeps = {
  // Can this build open SQLite at all (no: every build before the next one). Asked once, at once.
  available(): boolean;
  // The database with its tables (see openDefault); throws when it can't be opened.
  open(): Promise<SqlDb>;
  storage: AsyncStorageLike;
  seal(text: string): Promise<string>;
  unseal(raw: string | null): Promise<string | null>;
  // A step that failed (the start then keeps AsyncStorage): for the app's error log.
  report(what: string, error: unknown): void;
  now?: () => number; // the clock (tests)
  cacheMoveMs?: number; // CACHE_MOVE_MS (tests)
};

export const DB_NAME = 'durar-messenger.db';
// A sign-out on purpose while this start couldn't use SQLite: the employee's records there go at
// the next start that can (value: when it was asked, so it is applied once).
const WIPE = 'durar.kv.wipe:';
const MAX_PARAMS = 500; // keys in one IN (...) list
const ROWS = 100; // rows in one INSERT
const READ_CHUNK = 50; // records read from AsyncStorage at a time while moving in (about 30 KB each)
// How long moving the saved chats in may take on a start (ms; checked between READ_CHUNKs, so a
// little more in practice). Below busy_timeout (SCHEMA), so a second runtime waiting for it
// doesn't give up on SQLite.
export const CACHE_MOVE_MS = 3000;

// outbox.ts's records: messenger.<user>.<record>, or messenger.<user>.thread.<chat>[.<chunk>].
// Other keys under messenger. stay in AsyncStorage (the session, push tokens, stickers…).
const RECORDS = new Set(['outbox', 'drafts', 'chats', 'directory', 'directoryAt', 'callsSeenAt', 'seq']);
export function recordOf(key: string): {user: string; record: string} | null {
  if (!key.startsWith('messenger.')) return null;
  const rest = key.slice('messenger.'.length);
  const thread = rest.indexOf('.thread.');
  if (thread > 0) return {user: rest.slice(0, thread), record: rest.slice(thread + 1)};
  const dot = rest.lastIndexOf('.');
  if (dot <= 0) return null;
  const record = rest.slice(dot + 1);
  return RECORDS.has(record) ? {user: rest.slice(0, dot), record} : null;
}
const isCache = (record: string) =>
  record === 'chats' || record === 'seq' || record.startsWith('thread.');

// The first key after every key starting with prefix (SQLite compares text byte by byte).
export function prefixEnd(prefix: string) {
  return prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1);
}
// A short fingerprint of a text (length and a hash): enough to tell a copy is the same.
export function fingerprint(text: string) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return `${text.length}:${h >>> 0}`;
}
const marks = (n: number) => Array.from({length: n}, () => '?').join(', ');
function chunked<T>(list: readonly T[], size: number) {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function asyncStore(s: AsyncStorageLike): Store {
  return {
    name: 'async-storage',
    getItem: key => s.getItem(key),
    setItem: (key, value) => s.setItem(key, value),
    removeItem: key => s.removeItem(key),
    multiGet: keys => s.multiGet(keys),
    multiRemove: keys => s.multiRemove(keys),
    getAllKeys: () => s.getAllKeys(),
    removePrefix: async prefix => {
      const keys = (await s.getAllKeys()).filter(k => k.startsWith(prefix));
      if (keys.length) await s.multiRemove(keys);
    },
  };
}

// The SQLite store: every operation in the order asked (like AsyncStorage's own queue), so a read
// sees every write asked before it. Writes waiting together go in one transaction (one disk sync);
// gets waiting together are one query. A transaction that fails is tried again one write at a
// time, so one bad write doesn't fail the others.
// done(failed, error or value)
type Done = (failed: boolean, result?: unknown) => void;
type Write = {kind: 'write'; entries: [string, string | null][]; prefix?: string; done: Done};
type Get = {kind: 'get'; keys: readonly string[]; done: Done};
type Read = {kind: 'read'; run: () => Promise<unknown>; done: Done};
type Op = Write | Get | Read;

export function sqliteStore(db: SqlDb): Store {
  const ops: Op[] = [];
  let draining = false;

  async function select(keys: readonly string[]) {
    const rows = new Map<string, string>();
    for (const part of chunked([...new Set(keys)], MAX_PARAMS)) {
      const found = await db.getAllAsync<{key: string; value: string}>(
        `SELECT key, value FROM kv WHERE key IN (${marks(part.length)})`,
        ...part,
      );
      for (const row of found) rows.set(row.key, row.value);
    }
    return rows;
  }
  async function apply(prefixes: string[], final: Map<string, string | null>) {
    for (const prefix of prefixes)
      await db.runAsync('DELETE FROM kv WHERE key >= ? AND key < ?', prefix, prefixEnd(prefix));
    const removed = [...final].filter(([, v]) => v === null).map(([k]) => k);
    for (const part of chunked(removed, MAX_PARAMS))
      await db.runAsync(`DELETE FROM kv WHERE key IN (${marks(part.length)})`, ...part);
    const set = [...final].filter((e): e is [string, string] => e[1] !== null);
    for (const part of chunked(set, ROWS))
      await db.runAsync(
        `INSERT OR REPLACE INTO kv (key, value) VALUES ${part.map(() => '(?, ?)').join(', ')}`,
        ...part.flat(),
      );
  }
  // The writes in order, as one end state: a prefix removal turns the keys set before it into
  // removals (prefixes are removed first, then single keys, then what is set).
  function collapse(batch: Write[]) {
    const prefixes: string[] = [];
    const final = new Map<string, string | null>();
    for (const op of batch) {
      if (op.prefix !== undefined) {
        prefixes.push(op.prefix);
        for (const key of final.keys()) if (key.startsWith(op.prefix)) final.set(key, null);
      }
      for (const [key, value] of op.entries) final.set(key, value);
    }
    return {prefixes, final};
  }
  async function commit(batch: Write[]) {
    try {
      const {prefixes, final} = collapse(batch);
      await db.withTransactionAsync(() => apply(prefixes, final));
      for (const op of batch) op.done(false);
    } catch (error) {
      if (batch.length === 1) {
        batch[0].done(true, error);
        return;
      }
      for (const op of batch) {
        try {
          const {prefixes, final} = collapse([op]);
          await db.withTransactionAsync(() => apply(prefixes, final));
          op.done(false);
        } catch (e) {
          op.done(true, e);
        }
      }
    }
  }
  async function drain() {
    try {
      while (ops.length) {
        const head = ops[0];
        if (head.kind === 'write') {
          const batch: Write[] = [];
          while (ops.length && ops[0].kind === 'write') batch.push(ops.shift() as Write);
          await commit(batch);
        } else if (head.kind === 'get') {
          const batch: Get[] = [];
          while (ops.length && ops[0].kind === 'get') batch.push(ops.shift() as Get);
          try {
            const rows = await select(batch.flatMap(op => op.keys));
            for (const op of batch) op.done(false, rows);
          } catch (error) {
            for (const op of batch) op.done(true, error);
          }
        } else {
          ops.shift();
          try {
            head.done(false, await head.run());
          } catch (error) {
            head.done(true, error);
          }
        }
      }
    } finally {
      draining = false;
    }
  }
  // The queue starts on the next microtask, so everything asked in the same moment (the reads at
  // start, a save's writes) goes together.
  function queue(op: Op) {
    ops.push(op);
    if (!draining) {
      draining = true;
      Promise.resolve().then(drain);
    }
  }
  const write = (entries: [string, string | null][], prefix?: string) =>
    new Promise<void>((resolve, reject) =>
      queue({kind: 'write', entries, prefix, done: (failed, e) => (failed ? reject(e) : resolve())}),
    );
  const get = (keys: readonly string[]) =>
    new Promise<Map<string, string>>((resolve, reject) =>
      queue({kind: 'get', keys, done: (failed, r) => (failed ? reject(r) : resolve(r as Map<string, string>))}),
    );
  const read = <T,>(run: () => Promise<T>) =>
    new Promise<T>((resolve, reject) =>
      queue({kind: 'read', run, done: (failed, r) => (failed ? reject(r) : resolve(r as T))}),
    );

  return {
    name: 'sqlite',
    getItem: async key => (await get([key])).get(key) ?? null,
    setItem: (key, value) => write([[key, String(value)]]),
    removeItem: key => write([[key, null]]),
    multiGet: async keys => {
      const rows = await get(keys);
      return keys.map(key => [key, rows.get(key) ?? null] as const);
    },
    multiRemove: keys => write(keys.map(key => [key, null] as [string, null])),
    getAllKeys: () =>
      read(async () => (await db.getAllAsync<{key: string}>('SELECT key FROM kv')).map(r => r.key)),
    removePrefix: prefix => write([], prefix),
  };
}

// Joins two copies of the outgoing queue or of the drafts (see the top). kept: SQLite's;
// incoming: AsyncStorage's. Either may be sealed (box.ts); the result is sealed again.
async function joined(
  record: 'outbox' | 'drafts',
  kept: string,
  incoming: string,
  deps: Pick<KvDeps, 'seal' | 'unseal'>,
): Promise<string> {
  const parse = async (raw: string) => {
    try {
      const text = await deps.unseal(raw);
      return text ? JSON.parse(text) : null;
    } catch {
      return null;
    }
  };
  const [a, b] = await Promise.all([parse(kept), parse(incoming)]);
  if (b === null || typeof b !== 'object') return kept; // AsyncStorage's can't be read: ours stays
  if (a === null || typeof a !== 'object') return incoming;
  if (record === 'outbox') {
    if (!Array.isArray(a) || !Array.isArray(b)) return incoming;
    const id = (item: any) => (item && typeof item.clientId === 'string' ? item.clientId : null);
    const newer = new Map(b.filter(id).map(item => [id(item), item]));
    const out = a.map(item => (id(item) && newer.has(id(item)) ? newer.get(id(item)) : item));
    const have = new Set(a.map(id));
    for (const item of b) if (id(item) && !have.has(id(item))) out.push(item);
    return deps.seal(JSON.stringify(out));
  }
  if (Array.isArray(a) || Array.isArray(b)) return incoming;
  return deps.seal(JSON.stringify({...a, ...b}));
}

// absorb found a saved chat gone that it had listed a moment before (see there). Told by its name,
// not instanceof (Error subclasses don't survive every class transform).
const MOVED_MEANWHILE = 'MovedMeanwhile';
function movedMeanwhile() {
  const error = new Error('Saved chats were moved to the new store by another part of the app meanwhile');
  error.name = MOVED_MEANWHILE;
  return error;
}
const isMovedMeanwhile = (error: unknown) => (error as Error | null)?.name === MOVED_MEANWHILE;
function tooSlow(records: number, ms: number) {
  return new Error(
    `the saved chats took over ${Math.round(ms / 100) / 10} s to move (${records} records): they reload from the server`,
  );
}

export type AbsorbDeps = Pick<KvDeps, 'storage' | 'seal' | 'unseal' | 'report' | 'now' | 'cacheMoveMs'>;

// Copies keys (and applies the sign-out notes wipes) in one transaction, read back and compared
// inside it, then removes AsyncStorage's copies. Throws when anything before the removal fails: then
// AsyncStorage's records are untouched. tick: throws to give up (undoing the copy). Returns whether
// AsyncStorage's copies went (if not, they stay, and table moved remembers they were taken in).
async function moveIn(
  db: SqlDb,
  deps: AbsorbDeps,
  keys: readonly string[],
  wipes: readonly string[],
  tick: () => void = () => {},
): Promise<boolean> {
  const s = deps.storage;
  const wipeValues = new Map<string, string>();
  if (wipes.length)
    for (const [key, value] of await s.multiGet(wipes)) if (value !== null) wipeValues.set(key, value);
  // What earlier starts took in already (their removal from AsyncStorage failed): the same text
  // is not taken in again.
  const before = new Map<string, string>();
  for (const part of chunked([...keys, ...wipes], MAX_PARAMS))
    for (const row of await db.getAllAsync<{key: string; print: string}>(
      `SELECT key, print FROM moved WHERE key IN (${marks(part.length)})`,
      ...part,
    ))
      before.set(row.key, row.print);
  const prints = new Map<string, string>(); // AsyncStorage's text, per key
  if (before.size)
    for (const part of chunked(keys, READ_CHUNK)) {
      tick();
      for (const [key, value] of await s.multiGet(part))
        if (value !== null) prints.set(key, fingerprint(value));
    }
  const fresh = (key: string) => !before.size || before.get(key) !== prints.get(key);
  // Users whose saved chats come whole from AsyncStorage: any of those records is new to SQLite.
  const cacheUsers = new Set<string>();
  for (const key of keys) {
    const r = recordOf(key)!;
    if (isCache(r.record) && fresh(key)) cacheUsers.add(r.user);
  }
  const taken = keys.filter(key => {
    const r = recordOf(key)!;
    return isCache(r.record) ? cacheUsers.has(r.user) : fresh(key);
  });
  const wiping = wipes.filter(key => wipeValues.has(key) && before.get(key) !== wipeValues.get(key));

  const expected = new Map<string, string>(); // key -> fingerprint of what was written
  const moved = new Map<string, string>(); // key -> fingerprint of AsyncStorage's text
  for (const key of wiping) moved.set(key, wipeValues.get(key)!);
  if (taken.length || wiping.length)
    await db.withTransactionAsync(async () => {
      for (const key of wiping) {
        const prefix = key.slice(WIPE.length);
        await db.runAsync('DELETE FROM kv WHERE key >= ? AND key < ?', prefix, prefixEnd(prefix));
      }
      for (const user of cacheUsers) {
        const threads = `messenger.${user}.thread.`;
        await db.runAsync('DELETE FROM kv WHERE key >= ? AND key < ?', threads, prefixEnd(threads));
        await db.runAsync(
          'DELETE FROM kv WHERE key IN (?, ?)',
          `messenger.${user}.chats`,
          `messenger.${user}.seq`,
        );
      }
      for (const part of chunked(taken, READ_CHUNK)) {
        tick();
        const rows: [string, string][] = [];
        for (const [key, value] of await s.multiGet(part)) {
          if (value === null) {
            // Gone since the keys were listed: another JavaScript runtime of this app moved it in
            // meanwhile. A user's saved chats were just cleared above to be taken whole: undo, and
            // look again (moveCache).
            if (isCache(recordOf(key)!.record)) throw movedMeanwhile();
            continue;
          }
          const {record} = recordOf(key)!;
          let text = value;
          if (record === 'outbox' || record === 'drafts') {
            const [old] = await db.getAllAsync<{value: string}>(
              'SELECT value FROM kv WHERE key = ?',
              key,
            );
            if (old) text = await joined(record, old.value, value, deps);
          }
          rows.push([key, text]);
          expected.set(key, fingerprint(text));
          moved.set(key, fingerprint(value));
        }
        for (const rowsPart of chunked(rows, ROWS))
          await db.runAsync(
            `INSERT OR REPLACE INTO kv (key, value) VALUES ${rowsPart.map(() => '(?, ?)').join(', ')}`,
            ...rowsPart.flat(),
          );
      }
      // Read back and compared inside the transaction: a difference undoes all of it.
      for (const part of chunked([...expected.keys()], READ_CHUNK)) {
        tick();
        const found = await db.getAllAsync<{key: string; value: string}>(
          `SELECT key, value FROM kv WHERE key IN (${marks(part.length)})`,
          ...part,
        );
        const got = new Map(found.map(row => [row.key, fingerprint(row.value)]));
        for (const key of part)
          if (got.get(key) !== expected.get(key))
            throw new Error(`Records moved to the new store read back differently (${recordOf(key)?.record})`);
      }
      for (const part of chunked([...moved], ROWS))
        await db.runAsync(
          `INSERT OR REPLACE INTO moved (key, print) VALUES ${part.map(() => '(?, ?)').join(', ')}`,
          ...part.flat(),
        );
    });
  // Verified: AsyncStorage's copies go. If that fails they stay, and the next start sees they were
  // taken in already (moved).
  try {
    for (const part of chunked([...keys, ...wipes], MAX_PARAMS)) await s.multiRemove(part);
    return true;
  } catch (error) {
    deps.report('remove the moved copies', error);
    return false;
  }
}

const cacheKeys = (keys: readonly string[]) => keys.filter(k => isCache(recordOf(k)!.record));

// Step 2 (see the top): the saved chats, within CACHE_MOVE_MS. Never throws (step 1 is done: this
// start uses SQLite whatever happens here). Returns whether AsyncStorage's copies went.
async function moveCache(db: SqlDb, deps: AbsorbDeps, listed: readonly string[]): Promise<boolean> {
  const now = deps.now ?? Date.now;
  const limit = deps.cacheMoveMs ?? CACHE_MOVE_MS;
  const started = now();
  let keys = listed;
  const tick = () => {
    if (now() - started > limit) throw tooSlow(keys.length, limit);
  };
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        return await moveIn(db, deps, keys, [], tick);
      } catch (error) {
        if (!isMovedMeanwhile(error)) throw error;
        // Another runtime of the app moved saved chats in meanwhile: look again at what is left.
        // A second time, it is still at it: what it leaves is moved at the next start.
        if (attempt > 1) return false;
        keys = cacheKeys((await deps.storage.getAllKeys()).filter(k => recordOf(k) !== null));
        if (!keys.length) return true;
      }
    }
  } catch (error) {
    // Too slow, or the move failed (undone): AsyncStorage's saved chats are left out and reload
    // from the server. SQLite's own copy, if it has one (older), stays: it is whole up to its own
    // change number, from which the app catches up.
    deps.report('move the saved chats in', error);
    try {
      for (const part of chunked(keys, MAX_PARAMS)) await deps.storage.multiRemove(part);
      return true;
    } catch (e) {
      deps.report('remove the saved chats left out', e);
      return false;
    }
  }
}

// Moves what AsyncStorage still holds into SQLite, in two steps (see the top). Throws when step 1
// fails before AsyncStorage's copies are removed: then this start keeps AsyncStorage, whose records
// are untouched.
export async function absorb(db: SqlDb, given: AbsorbDeps) {
  // A report that throws must not turn a finished step 1 into a fallback to AsyncStorage.
  const deps: AbsorbDeps = {
    ...given,
    report: (what, error) => {
      try {
        given.report(what, error);
      } catch {
        /* dropped */
      }
    },
  };
  const all = await deps.storage.getAllKeys();
  const keys = all.filter(k => recordOf(k) !== null);
  const wipes = all.filter(k => k.startsWith(WIPE));
  if (!keys.length && !wipes.length) return;
  const cache = cacheKeys(keys);
  const small = keys.filter(k => !isCache(recordOf(k)!.record));
  let removed = true;
  if (small.length || wipes.length) removed = await moveIn(db, deps, small, wipes);
  if (cache.length) removed = (await moveCache(db, deps, cache)) && removed;
  // Every copy in AsyncStorage went: nothing taken in needs remembering.
  if (removed)
    try {
      await db.runAsync('DELETE FROM moved');
    } catch (error) {
      deps.report('remove the moved copies', error);
    }
}

export function createKv(deps: KvDeps) {
  // Reporting must never be in the way: a report that throws is dropped.
  const report = (what: string, error: unknown) => {
    try {
      deps.report(what, error);
    } catch {
      /* dropped */
    }
  };
  const fallback = asyncStore(deps.storage);
  const possible = (() => {
    try {
      return deps.available();
    } catch {
      return false;
    }
  })();
  // Known at once when this build has no SQLite: every call then goes straight to AsyncStorage.
  let current: Store | null = possible ? null : fallback;
  let choosing: Promise<Store> | null = null;
  function choose(): Promise<Store> {
    if (current) return Promise.resolve(current);
    return (choosing ||= (async () => {
      let db: SqlDb;
      try {
        db = await deps.open();
      } catch (error) {
        report('open', error);
        return (current = fallback);
      }
      try {
        await absorb(db, {...deps, report});
      } catch (error) {
        report('move the outgoing queue and drafts in', error);
        return (current = fallback);
      }
      return (current = sqliteStore(db));
    })());
  }
  // Calls asked while the store was being chosen run first, in the order asked. Until the last of
  // them has run, later calls queue behind them too: one made in a moment that was already queued
  // when the choice finished would otherwise run straight away and overtake them (a read before
  // the write asked ahead of it).
  let waiting = 0;
  const on = <T,>(run: (store: Store) => Promise<T>): Promise<T> => {
    if (current && waiting === 0) return run(current);
    waiting++;
    return choose().then(
      store => {
        waiting--;
        return run(store);
      },
      error => {
        waiting--;
        throw error;
      },
    );
  };

  return {
    // Which store this start uses (opens SQLite and moves records in the first time).
    backend: () => choose().then(store => store.name),
    getItem: (key: string) => on(s => s.getItem(key)),
    setItem: (key: string, value: string) => on(s => s.setItem(key, value)),
    removeItem: (key: string) => on(s => s.removeItem(key)),
    multiGet: (keys: readonly string[]) => on(s => s.multiGet(keys)),
    multiRemove: (keys: readonly string[]) => on(s => s.multiRemove(keys)),
    getAllKeys: () => on(s => s.getAllKeys()),
    // Signing out on purpose: every record under prefix goes, also AsyncStorage's (other code
    // keeps some there, e.g. stickers). When this start couldn't open SQLite though the build has
    // it, SQLite's copy goes at the next start that can.
    wipePrefix: (prefix: string) =>
      on(async s => {
        await s.removePrefix(prefix);
        if (s !== fallback) await fallback.removePrefix(prefix);
        else if (possible) await deps.storage.setItem(WIPE + prefix, String(Date.now()));
      }),
  };
}
export type Kv = ReturnType<typeof createKv>;

// kv: the records. moved: what was taken in from AsyncStorage while its copy there remains
// (key -> fingerprint of AsyncStorage's text; emptied once AsyncStorage's copies are gone).
// WAL with synchronous FULL: a commit is on disk before it is reported done, and a crash or a
// power cut mid-write leaves the last commit whole. busy_timeout: should a second JavaScript
// runtime of the app ever open the file at the same moment (a background task normally starts the
// app's own React host, the one the screen then uses), it waits for the other's write instead of
// failing at once, which would send that start back to AsyncStorage.
export const SCHEMA = [
  'PRAGMA busy_timeout = 5000',
  'PRAGMA journal_mode = WAL',
  'PRAGMA synchronous = FULL',
  'CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS moved (key TEXT PRIMARY KEY NOT NULL, print TEXT NOT NULL)',
].join(';\n') + ';';

// expo-sqlite, required only when this build has it (its JavaScript fails to load without it).
async function openDefault(): Promise<SqlDb> {
  const SQLite = require('expo-sqlite') as typeof import('expo-sqlite');
  const db = (await SQLite.openDatabaseAsync(DB_NAME)) as unknown as SqlDb;
  await db.execAsync(SCHEMA);
  // iPhone: the new folder stays out of iCloud and computer backups, like AsyncStorage's.
  if (Platform.OS === 'ios')
    try {
      (require('./callKit') as typeof import('./callKit')).callKit.excludeFromBackup();
    } catch {
      /* not essential */
    }
  return db;
}

let reported = false;
export const kv = createKv({
  // The database class, not just the module: present only where expo-sqlite's native side is.
  // expo is required here, not at the top: should it fail to load (a test that stubs React Native),
  // that means no SQLite (createKv), not a Messenger that fails to load.
  available: () => {
    if (Platform.OS === 'web') return false;
    const {requireOptionalNativeModule} = require('expo') as typeof import('expo');
    return typeof requireOptionalNativeModule<{NativeDatabase?: unknown}>('ExpoSQLite')?.NativeDatabase === 'function';
  },
  open: openDefault,
  storage: AsyncStorage as unknown as AsyncStorageLike,
  seal,
  unseal,
  report: (what, error) => {
    if (reported) return; // once a start is enough
    reported = true;
    try {
      const {logError} = require('./errorLog') as typeof import('./errorLog');
      logError('other', `Phone store: could not ${what}: ${(error as any)?.message ?? error}`, {store: 'sqlite'});
    } catch {
      /* reporting must never make it worse */
    }
  },
});
