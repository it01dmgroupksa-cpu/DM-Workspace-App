import {beforeEach, describe, expect, it, jest} from '@jest/globals';
import {
  SCHEMA,
  absorb,
  createKv,
  fingerprint,
  prefixEnd,
  recordOf,
  type AsyncStorageLike,
  type KvDeps,
  type SqlDb,
} from '../src/messenger/kvStore';

// Messenger's own SQLite store (kvStore.ts), against a real SQLite (Node's node:sqlite) standing in
// for expo-sqlite, and an in-memory AsyncStorage. Node versions without node:sqlite (before 22.5)
// skip the parts that need it.
const hasSqlite = (() => {
  try {
    require('node:sqlite');
    return true;
  } catch {
    return false;
  }
})();
const withSqlite = hasSqlite ? describe : describe.skip;

type Row = Record<string, string>;
function realDb() {
  const {DatabaseSync} = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const stats = {transactions: 0, statements: [] as string[]};
  // A statement that fails when it matches (a full disk, a broken driver).
  let failWhen: ((sql: string, params: unknown[]) => boolean) | null = null;
  // Changes what a SELECT gives back (a driver that mangles text).
  let mangle: ((rows: Row[]) => Row[]) | null = null;
  const check = (sql: string, params: unknown[]) => {
    stats.statements.push(sql);
    if (failWhen?.(sql, params)) throw new Error('disk full');
  };
  const api: SqlDb = {
    execAsync: async sql => void db.exec(sql),
    runAsync: async (sql, ...params) => {
      check(sql, params);
      return db.prepare(sql).run(...params);
    },
    getAllAsync: async <T,>(sql: string, ...params: (string | number | null)[]) => {
      check(sql, params);
      const rows = db.prepare(sql).all(...params).map((r: any) => ({...r})) as Row[];
      return (mangle ? mangle(rows) : rows) as unknown as T[];
    },
    withTransactionAsync: async task => {
      stats.transactions++;
      db.exec('BEGIN');
      try {
        await task();
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
  db.exec(SCHEMA.replace(/PRAGMA[^;]*;/g, ''));
  const rows = (table: 'kv' | 'moved') =>
    Object.fromEntries(
      db.prepare(`SELECT * FROM ${table} ORDER BY key`).all().map((r: any) => [r.key, r.value ?? r.print]),
    );
  return {
    api,
    stats,
    rows,
    failWhen: (f: typeof failWhen) => (failWhen = f),
    mangle: (f: typeof mangle) => (mangle = f),
  };
}

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const storage: AsyncStorageLike & {data: Map<string, string>} = {
    data,
    getItem: jest.fn(async (k: string) => data.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => void data.set(k, v)),
    removeItem: jest.fn(async (k: string) => void data.delete(k)),
    multiGet: jest.fn(async (keys: readonly string[]) => keys.map(k => [k, data.get(k) ?? null] as const)),
    multiRemove: jest.fn(async (keys: readonly string[]) => keys.forEach(k => data.delete(k))),
    getAllKeys: jest.fn(async () => [...data.keys()]),
  };
  return storage;
}

// Sealing as box.ts does on a phone that can: the stored text is not the plain text.
const seal = async (t: string) => 'S' + t;
const unseal = async (r: string | null) => (r === null ? null : r.startsWith('S') ? r.slice(1) : r);

function deps(db: ReturnType<typeof realDb> | null, storage: AsyncStorageLike, more: Partial<KvDeps> = {}) {
  const report = jest.fn();
  const open = jest.fn(async () => {
    if (!db) throw new Error('no sqlite');
    return db.api;
  });
  return {available: () => true, open, storage, seal, unseal, report, ...more} as KvDeps & {
    report: jest.Mock;
    open: jest.Mock;
  };
}

const U = 'messenger.ali@example.com.';
const sealedJson = (v: unknown) => 'S' + JSON.stringify(v);

describe('which records move', () => {
  it("takes outbox.ts's records and leaves every other key where it is", () => {
    expect(recordOf(U + 'outbox')).toEqual({user: 'ali@example.com', record: 'outbox'});
    expect(recordOf(U + 'thread.c1')).toEqual({user: 'ali@example.com', record: 'thread.c1'});
    expect(recordOf(U + 'thread.c1.a')).toEqual({user: 'ali@example.com', record: 'thread.c1.a'});
    for (const r of ['drafts', 'chats', 'directory', 'directoryAt', 'callsSeenAt', 'seq'])
      expect(recordOf(U + r)?.record).toBe(r);
    for (const other of [
      U + 'stickers',
      'messenger.session',
      'messenger.lastUser',
      'messenger.autoStatus.queue',
      'messenger.blocked.ali@example.com',
      'messenger.emoji.recent.ali@example.com',
      'messenger.voicePlayed.ali@example.com',
      'durar.errorLog.queue',
      'biometric.credentials',
    ])
      expect(recordOf(other)).toBeNull();
  });

  it('finds every key under a prefix with a range', () => {
    expect(prefixEnd('messenger.u.')).toBe('messenger.u/');
    expect('messenger.u.thread.x' < prefixEnd('messenger.u.')).toBe(true);
    expect('messenger.u0' < prefixEnd('messenger.u.')).toBe(false);
  });
});

describe('builds without SQLite', () => {
  it('use AsyncStorage directly, without opening anything', async () => {
    const storage = memoryStorage({a: '1'});
    const d = deps(null, storage, {available: () => false});
    const kv = createKv(d);
    expect(await kv.getItem('a')).toBe('1');
    await kv.setItem(U + 'outbox', 'x');
    expect(storage.data.get(U + 'outbox')).toBe('x');
    expect(await kv.backend()).toBe('async-storage');
    expect(d.open).not.toHaveBeenCalled();
    await kv.wipePrefix(U);
    expect(storage.data.has(U + 'outbox')).toBe(false);
    expect([...storage.data.keys()]).toEqual(['a']); // no wipe note: there is no SQLite to clear
  });
});

withSqlite('moving in on the first start with SQLite', () => {
  const before = {
    [U + 'outbox']: sealedJson([{clientId: 'a', conversationId: 'c1'}]),
    [U + 'drafts']: sealedJson({c1: 'hi'}),
    [U + 'chats']: sealedJson({conversations: [], people: [], threads: ['c1']}),
    [U + 'thread.c1']: sealedJson({chunks: [{id: '0', first: 'x', last: 'y'}]}),
    [U + 'thread.c1.0']: 'plain text, saved before sealing: كلمة 👋',
    [U + 'seq']: 'S42',
    [U + 'stickers']: '["kept in AsyncStorage"]',
    'messenger.session': 'session',
  };

  it('copies every record, checks it, then removes it from AsyncStorage', async () => {
    const db = realDb();
    const storage = memoryStorage(before);
    const kv = createKv(deps(db, storage));
    expect(await kv.backend()).toBe('sqlite');
    const moved = Object.keys(before).filter(k => recordOf(k));
    expect(db.rows('kv')).toEqual(Object.fromEntries(moved.map(k => [k, before[k]])));
    expect([...storage.data.keys()].sort()).toEqual([U + 'stickers', 'messenger.session']);
    expect(db.rows('moved')).toEqual({});
    // Reads and writes now go to SQLite.
    expect(await kv.getItem(U + 'thread.c1.0')).toBe(before[U + 'thread.c1.0']);
    await kv.setItem(U + 'seq', 'S43');
    expect(db.rows('kv')[U + 'seq']).toBe('S43');
    expect(storage.data.has(U + 'seq')).toBe(false);
  });

  it('is harmless to run again (nothing left to move, nothing changed)', async () => {
    const db = realDb();
    const storage = memoryStorage(before);
    await createKv(deps(db, storage)).backend();
    const copy = db.rows('kv');
    const again = createKv(deps(db, storage));
    expect(await again.backend()).toBe('sqlite');
    expect(db.rows('kv')).toEqual(copy);
  });

  it('loses nothing when another part of the app moves the records in at the same moment', async () => {
    const db = realDb();
    const storage = memoryStorage(before);
    // The other runtime (a background task): moved everything in and removed AsyncStorage's copies…
    await createKv(deps(db, storage)).backend();
    const copy = db.rows('kv');
    // …just after this one listed AsyncStorage's keys.
    const listAll = storage.getAllKeys;
    let listed = false;
    storage.getAllKeys = async () => {
      if (listed) return listAll();
      listed = true;
      return Object.keys(before);
    };
    const d = deps(db, storage);
    const kv = createKv(d);
    expect(await kv.backend()).toBe('sqlite');
    expect(db.rows('kv')).toEqual(copy); // the saved chats were not cleared
    expect(db.rows('moved')).toEqual({});
    expect(d.report).not.toHaveBeenCalled();
    expect(await kv.getItem(U + 'thread.c1.0')).toBe(before[U + 'thread.c1.0']);
  });

  it('keeps AsyncStorage when SQLite reads back something else, and tries again next start', async () => {
    const db = realDb();
    const storage = memoryStorage(before);
    db.mangle(rows => rows.map(r => (r.value ? {...r, value: r.value + '?'} : r)));
    const d = deps(db, storage);
    const kv = createKv(d);
    expect(await kv.backend()).toBe('async-storage');
    expect(d.report).toHaveBeenCalledWith('move the outgoing queue and drafts in', expect.any(Error));
    expect(Object.fromEntries(storage.data)).toEqual(before); // untouched
    expect(db.rows('kv')).toEqual({}); // the copy was undone
    expect(db.rows('moved')).toEqual({});
    // This start writes to AsyncStorage as before.
    await kv.setItem(U + 'seq', 'S50');
    expect(storage.data.get(U + 'seq')).toBe('S50');
    // The next start moves everything, the newer number too.
    db.mangle(null);
    expect(await createKv(deps(db, storage)).backend()).toBe('sqlite');
    expect(db.rows('kv')[U + 'seq']).toBe('S50');
    expect(storage.data.has(U + 'seq')).toBe(false);
  });

  it('keeps the order asked while the store is being chosen: a later read never overtakes a write', async () => {
    // A reader whose turn comes in any moment around the choice finishing (n microtasks later)
    // must see the write asked before it, never the moved-in value.
    for (let n = 0; n < 120; n++) {
      const db = realDb();
      const storage = memoryStorage({[U + 'seq']: 'S1'});
      const kv = createKv(deps(db, storage));
      const write = kv.setItem(U + 'seq', 'S2');
      const read = (async () => {
        for (let i = 0; i < n; i++) await null;
        return kv.getItem(U + 'seq');
      })();
      await write;
      expect([n, await read]).toEqual([n, 'S2']);
    }
  });

  it('a report that throws is not in the way', async () => {
    const storage = memoryStorage(before);
    const kv = createKv(
      deps(null, storage, {
        report: () => {
          throw new Error('reporting broke');
        },
      }),
    );
    expect(await kv.backend()).toBe('async-storage');
    expect(await kv.getItem(U + 'drafts')).toBe(before[U + 'drafts']);
  });

  it('keeps AsyncStorage when SQLite cannot be opened', async () => {
    const storage = memoryStorage(before);
    const d = deps(null, storage);
    const kv = createKv(d);
    expect(await kv.backend()).toBe('async-storage');
    expect(d.report).toHaveBeenCalledWith('open', expect.any(Error));
    expect(await kv.getItem(U + 'drafts')).toBe(before[U + 'drafts']);
  });

  it('rolls the copy back when a write fails halfway', async () => {
    const db = realDb();
    const storage = memoryStorage(before);
    db.failWhen(sql => sql.startsWith('INSERT OR REPLACE INTO kv'));
    expect(await createKv(deps(db, storage)).backend()).toBe('async-storage');
    expect(db.rows('kv')).toEqual({});
    expect(Object.fromEntries(storage.data)).toEqual(before);
  });
});

withSqlite('the first start does not wait long for the saved chats', () => {
  // A large set of saved chats: the chat list, a manifest, 160 chunks and the number.
  const big = (version: string) => {
    const out: Record<string, string> = {
      [U + 'chats']: sealedJson({threads: ['c1'], version}),
      [U + 'thread.c1']: `manifest ${version}`,
      [U + 'seq']: `S${version}`,
    };
    for (let i = 0; i < 160; i++) out[`${U}thread.c1.${i}`] = `chunk ${i} ${version}`;
    return out;
  };
  const small = {
    [U + 'outbox']: sealedJson([{clientId: 'a', conversationId: 'c1'}]),
    [U + 'drafts']: sealedJson({c1: 'hi'}),
    [U + 'directory']: 'directory',
    'messenger.session': 'session',
  };
  // Every read from AsyncStorage takes a second (a slow phone, a big copy).
  function slow(storage: ReturnType<typeof memoryStorage>) {
    let t = 0;
    const multiGet = storage.multiGet;
    storage.multiGet = jest.fn(async (keys: readonly string[]) => {
      t += 1000;
      return multiGet(keys);
    });
    return () => t;
  }
  const messengerKeys = (storage: ReturnType<typeof memoryStorage>) =>
    [...storage.data.keys()].filter(k => recordOf(k));

  it('moves the queue and drafts, and leaves saved chats that take too long to reload from the server', async () => {
    const db = realDb();
    const storage = memoryStorage({...small, ...big('1')});
    const now = slow(storage);
    const d = deps(db, storage, {now, cacheMoveMs: 2500});
    const kv = createKv(d);
    expect(await kv.backend()).toBe('sqlite');
    // Step 1 is in SQLite; step 2 was undone after its third read (of four), not finished.
    expect(db.rows('kv')).toEqual({
      [U + 'outbox']: small[U + 'outbox'],
      [U + 'drafts']: small[U + 'drafts'],
      [U + 'directory']: 'directory',
    });
    expect(now()).toBe(4000);
    expect(d.report).toHaveBeenCalledTimes(1);
    expect(d.report).toHaveBeenCalledWith('move the saved chats in', expect.any(Error));
    expect(String(d.report.mock.calls[0][1])).toMatch(/took over 2\.5 s to move \(163 records\)/);
    // AsyncStorage's saved chats are gone too: no later start pays for them again.
    expect(messengerKeys(storage)).toEqual([]);
    expect(storage.data.get('messenger.session')).toBe('session');
    expect(db.rows('moved')).toEqual({});
    // This start reads and writes SQLite: the queue and drafts are there, the chats load from the server.
    expect(await kv.getItem(U + 'outbox')).toBe(small[U + 'outbox']);
    expect(await kv.getItem(U + 'chats')).toBeNull();
    await kv.setItem(U + 'seq', 'S9');
    expect(db.rows('kv')[U + 'seq']).toBe('S9');
    // The next start has nothing left to move.
    const again = deps(db, storage);
    expect(await createKv(again).backend()).toBe('sqlite');
    expect(again.report).not.toHaveBeenCalled();
  });

  it('moves saved chats that fit in the time', async () => {
    const db = realDb();
    const storage = memoryStorage({...small, ...big('1')});
    const d = deps(db, storage, {now: slow(storage), cacheMoveMs: 10_000});
    expect(await createKv(d).backend()).toBe('sqlite');
    expect(d.report).not.toHaveBeenCalled();
    expect(Object.keys(db.rows('kv')).length).toBe(3 + 163);
    expect(messengerKeys(storage)).toEqual([]);
  });

  it("keeps SQLite's own older saved chats when AsyncStorage's newer ones are left out", async () => {
    const db = realDb();
    const storage = memoryStorage({...small, ...big('1')});
    await createKv(deps(db, storage)).backend();
    const first = db.rows('kv');
    // A start that couldn't open SQLite saved newer chats in AsyncStorage.
    for (const [k, v] of Object.entries(big('2'))) storage.data.set(k, v);
    const d = deps(db, storage, {now: slow(storage), cacheMoveMs: 2500});
    expect(await createKv(d).backend()).toBe('sqlite');
    // Its own set, whole up to its own number (the app catches up from there).
    expect(db.rows('kv')).toEqual(first);
    expect(messengerKeys(storage)).toEqual([]);
  });

  it('a failed move of the saved chats does not send the start back to AsyncStorage', async () => {
    const db = realDb();
    const storage = memoryStorage({...small, ...big('1')});
    db.failWhen((sql, params) => sql.startsWith('INSERT OR REPLACE INTO kv') && params.includes(U + 'seq'));
    const d = deps(db, storage, {
      report: jest.fn(() => {
        throw new Error('reporting broke too');
      }),
    });
    const kv = createKv(d);
    expect(await kv.backend()).toBe('sqlite');
    expect(d.report).toHaveBeenCalledWith('move the saved chats in', expect.any(Error));
    expect(Object.keys(db.rows('kv')).sort()).toEqual([U + 'directory', U + 'drafts', U + 'outbox']);
    expect(messengerKeys(storage)).toEqual([]);
    expect(await kv.getItem(U + 'drafts')).toBe(small[U + 'drafts']);
  });

  it('when removing the left-out chats fails, the next start tries again', async () => {
    const db = realDb();
    const storage = memoryStorage({...small, ...big('1')});
    const now = slow(storage);
    const multiRemove = storage.multiRemove as jest.Mock<any>;
    // Step 1's removal works; the left-out chats' removal fails.
    multiRemove.mockImplementationOnce(async (keys: readonly string[]) => keys.forEach(k => storage.data.delete(k)));
    multiRemove.mockRejectedValueOnce(new Error('busy'));
    const d = deps(db, storage, {now, cacheMoveMs: 2500});
    expect(await createKv(d).backend()).toBe('sqlite');
    expect(d.report).toHaveBeenCalledWith('remove the saved chats left out', expect.any(Error));
    expect(messengerKeys(storage).length).toBe(163);
    // Next start, fast this time: they move in.
    const next = deps(db, storage);
    expect(await createKv(next).backend()).toBe('sqlite');
    expect(next.report).not.toHaveBeenCalled();
    expect(Object.keys(db.rows('kv')).length).toBe(3 + 163);
    expect(messengerKeys(storage)).toEqual([]);
    expect(db.rows('moved')).toEqual({});
  });
});

withSqlite('records written to AsyncStorage later (a start that could not open SQLite, an older app version)', () => {
  it('joins queues and drafts, and takes that user’s saved chats whole', async () => {
    const db = realDb();
    const storage = memoryStorage({
      [U + 'outbox']: sealedJson([
        {clientId: 'a', conversationId: 'c1', body: 'first'},
        {clientId: 'b', conversationId: 'c1', body: 'second', attempts: 0},
      ]),
      [U + 'drafts']: sealedJson({c1: 'mine', c2: 'old'}),
      [U + 'chats']: sealedJson({threads: ['c1', 'c2']}),
      [U + 'thread.c1']: 'manifest c1',
      [U + 'thread.c1.0']: 'chunk c1',
      [U + 'thread.c2']: 'manifest c2',
      [U + 'thread.c2.0']: 'chunk c2',
      [U + 'seq']: 'S10',
      [U + 'directory']: 'old directory',
    });
    await createKv(deps(db, storage)).backend();
    // The older version ran next: it started from an empty AsyncStorage and wrote its own.
    storage.data.set(U + 'outbox', sealedJson([
      {clientId: 'b', conversationId: 'c1', body: 'second', attempts: 3},
      {clientId: 'c', conversationId: 'c2', body: 'third'},
    ]));
    storage.data.set(U + 'drafts', sealedJson({c2: 'new', c3: 'other'}));
    storage.data.set(U + 'chats', sealedJson({threads: ['c1']}));
    storage.data.set(U + 'thread.c1', 'manifest c1 v2');
    storage.data.set(U + 'thread.c1.1', 'chunk c1 v2');
    storage.data.set(U + 'seq', 'S20');
    storage.data.set('messenger.other.seq', 'S5');
    const kv = createKv(deps(db, storage));
    expect(await kv.backend()).toBe('sqlite');
    const rows = db.rows('kv');
    const outbox = JSON.parse((await unseal(rows[U + 'outbox']))!);
    expect(outbox.map((i: any) => [i.clientId, i.attempts])).toEqual([
      ['a', undefined],
      ['b', 3],
      ['c', undefined],
    ]);
    expect(JSON.parse((await unseal(rows[U + 'drafts']))!)).toEqual({c1: 'mine', c2: 'new', c3: 'other'});
    // The saved chats: AsyncStorage's set only (c2 and the old chunk went), and its number.
    expect(Object.keys(rows).filter(k => k.includes('.thread.')).sort()).toEqual([
      U + 'thread.c1',
      U + 'thread.c1.1',
    ]);
    expect(rows[U + 'seq']).toBe('S20');
    expect(rows[U + 'directory']).toBe('old directory');
    expect(rows['messenger.other.seq']).toBe('S5');
    expect(storage.data.size).toBe(0);
  });

  it('does not take the same text in twice when removing it from AsyncStorage failed', async () => {
    const db = realDb();
    const storage = memoryStorage({
      [U + 'chats']: 'chats v1',
      [U + 'thread.c1']: 'manifest v1',
      [U + 'seq']: 'S1',
      [U + 'drafts']: sealedJson({c1: 'a'}),
    });
    // Both steps' removals (the drafts, then the saved chats).
    (storage.multiRemove as jest.Mock<any>)
      .mockRejectedValueOnce(new Error('busy'))
      .mockRejectedValueOnce(new Error('busy'));
    const d = deps(db, storage);
    const kv = createKv(d);
    expect(await kv.backend()).toBe('sqlite');
    expect(d.report).toHaveBeenCalledWith('remove the moved copies', expect.any(Error));
    expect(Object.keys(db.rows('moved')).length).toBe(4);
    // This start saves newer chats in SQLite.
    await kv.setItem(U + 'chats', 'chats v2');
    await kv.setItem(U + 'thread.c1', 'manifest v2');
    await kv.setItem(U + 'seq', 'S2');
    await kv.setItem(U + 'drafts', sealedJson({c1: 'b'}));
    // Next start: AsyncStorage's old copies are recognised and only removed.
    expect(await createKv(deps(db, storage)).backend()).toBe('sqlite');
    expect(db.rows('kv')).toEqual({
      [U + 'chats']: 'chats v2',
      [U + 'thread.c1']: 'manifest v2',
      [U + 'seq']: 'S2',
      [U + 'drafts']: sealedJson({c1: 'b'}),
    });
    expect(storage.data.size).toBe(0);
    expect(db.rows('moved')).toEqual({});
  });

  it('a sign-out while SQLite could not open clears its copy at the next start that can', async () => {
    const db = realDb();
    const storage = memoryStorage({
      [U + 'outbox']: sealedJson([]),
      [U + 'seq']: 'S1',
      'messenger.bob.seq': 'S9',
    });
    await createKv(deps(db, storage)).backend();
    // A start where SQLite failed: the sign-out leaves a note.
    const failing = createKv(deps(null, storage));
    await failing.setItem(U + 'stickers', 'x');
    await failing.wipePrefix(U);
    expect([...storage.data.keys()]).toEqual([expect.stringMatching(/^durar\.kv\.wipe:/)]);
    // Ali signs in again in that same start and queues something.
    await failing.setItem(U + 'outbox', sealedJson([{clientId: 'z', conversationId: 'c'}]));
    expect(await createKv(deps(db, storage)).backend()).toBe('sqlite');
    expect(db.rows('kv')).toEqual({
      [U + 'outbox']: sealedJson([{clientId: 'z', conversationId: 'c'}]),
      'messenger.bob.seq': 'S9',
    });
    expect(storage.data.size).toBe(0);
  });
});

withSqlite('the SQLite store', () => {
  async function opened(initial: Record<string, string> = {}) {
    const db = realDb();
    const storage = memoryStorage(initial);
    const kv = createKv(deps(db, storage));
    await kv.backend();
    db.stats.transactions = 0;
    return {db, storage, kv};
  }

  it('keeps the order asked: a read sees every write asked before it', async () => {
    const {kv} = await opened();
    const results = await Promise.all([
      kv.setItem('a', '1'),
      kv.setItem('b', '2'),
      kv.removeItem('a'),
      kv.getItem('a'),
      kv.multiGet(['a', 'b', 'c']),
      kv.setItem('a', '3'),
      kv.getItem('a'),
      kv.getAllKeys(),
    ]);
    expect(results.slice(3, 7)).toEqual([null, [['a', null], ['b', '2'], ['c', null]], undefined, '3']);
    expect([...(results[7] as string[])].sort()).toEqual(['a', 'b']);
  });

  it('commits writes that arrive together in one transaction', async () => {
    const {db, kv} = await opened();
    await Promise.all(Array.from({length: 20}, (_, i) => kv.setItem(`k${i}`, `v${i}`)));
    expect(db.stats.transactions).toBe(1);
    expect(Object.keys(db.rows('kv')).length).toBe(20);
  });

  it('answers gets asked together with one query', async () => {
    const {db, kv} = await opened({[U + 'drafts']: 'd', [U + 'outbox']: 'o', [U + 'seq']: 's'});
    db.stats.statements.length = 0;
    const [a, b, c] = await Promise.all([kv.getItem(U + 'drafts'), kv.getItem(U + 'outbox'), kv.multiGet([U + 'seq'])]);
    expect([a, b, c]).toEqual(['d', 'o', [[U + 'seq', 's']]]);
    expect(db.stats.statements.filter(s => s.startsWith('SELECT'))).toHaveLength(1);
  });

  it('one failing write does not fail the others in its transaction', async () => {
    const {db, kv} = await opened();
    db.failWhen((sql, params) => sql.startsWith('INSERT') && params.includes('bad'));
    const results = await Promise.allSettled([kv.setItem('x', 'ok'), kv.setItem('y', 'bad'), kv.setItem('z', 'ok')]);
    expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect(db.rows('kv')).toEqual({x: 'ok', z: 'ok'});
  });

  it('removes a prefix in order with the writes around it', async () => {
    const {db, storage, kv} = await opened();
    storage.data.set(U + 'stickers', 's');
    storage.data.set('messenger.session', 'keep');
    await Promise.all([kv.setItem(U + 'seq', '1'), kv.setItem('messenger.bob.seq', '2'), kv.wipePrefix(U), kv.setItem(U + 'drafts', 'after')]);
    expect(db.rows('kv')).toEqual({'messenger.bob.seq': '2', [U + 'drafts']: 'after'});
    // AsyncStorage's records of that employee (stickers) go too.
    expect([...storage.data.keys()]).toEqual(['messenger.session']);
  });

  it('handles more keys than fit in one statement', async () => {
    const {kv} = await opened();
    const keys = Array.from({length: 1234}, (_, i) => `k${String(i).padStart(4, '0')}`);
    await Promise.all(keys.map(k => kv.setItem(k, k + '!')));
    const pairs = await kv.multiGet(keys);
    expect(pairs.every(([k, v]) => v === k + '!')).toBe(true);
    await kv.multiRemove(keys.slice(0, 1000));
    expect((await kv.getAllKeys()).length).toBe(234);
  });
});

withSqlite('absorb by itself', () => {
  let db: ReturnType<typeof realDb>;
  beforeEach(() => {
    db = realDb();
  });
  it('does nothing (not even a transaction) when AsyncStorage holds no Messenger records', async () => {
    const storage = memoryStorage({'messenger.session': 's'});
    await absorb(db.api, {storage, seal, unseal, report: jest.fn()});
    expect(db.stats.transactions).toBe(0);
    expect(storage.data.size).toBe(1);
  });
  it('fingerprints tell texts apart', () => {
    expect(fingerprint('abc')).not.toBe(fingerprint('abd'));
    expect(fingerprint('كلمة')).toBe(fingerprint('كلمة'));
  });
});
