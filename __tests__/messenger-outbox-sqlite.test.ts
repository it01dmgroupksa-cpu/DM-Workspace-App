import {beforeEach, describe, expect, it, jest} from '@jest/globals';

// outbox.ts on Messenger's own SQLite store (kvStore.ts), as on the next APK / iOS build: what an
// older build saved in AsyncStorage moves in at the first start, and the chat cache, the queue,
// drafts and the sign-out wipe then work on SQLite. A real SQLite (node:sqlite) stands in for
// expo-sqlite.

jest.mock('../src/messenger/kvStore', () => {
  const actual = jest.requireActual('../src/messenger/kvStore') as typeof import('../src/messenger/kvStore');
  let DatabaseSync: any;
  try {
    DatabaseSync = require('node:sqlite').DatabaseSync;
  } catch {
    return actual; // Node before 22.5: the tests below are skipped
  }
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(actual.SCHEMA.replace(/PRAGMA[^;]*;/g, ''));
  const db = {
    execAsync: async (sql: string) => void sqlite.exec(sql),
    runAsync: async (sql: string, ...params: any[]) => sqlite.prepare(sql).run(...params),
    getAllAsync: async (sql: string, ...params: any[]) =>
      sqlite.prepare(sql).all(...params).map((r: any) => ({...r})),
    withTransactionAsync: async (task: () => Promise<void>) => {
      sqlite.exec('BEGIN');
      try {
        await task();
        sqlite.exec('COMMIT');
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
    },
  };
  const s = require('@react-native-async-storage/async-storage');
  const storage = s.default ?? s;
  const kv = actual.createKv({
    available: () => true,
    open: async () => db,
    storage,
    seal: async (t: string) => t,
    unseal: async (r: string | null) => r,
    report: () => {},
  });
  return {
    ...actual,
    kv,
    mockRows: () =>
      Object.fromEntries(sqlite.prepare('SELECT key, value FROM kv ORDER BY key').all().map((r: any) => [r.key, r.value])),
  };
});

import AsyncStorage from '@react-native-async-storage/async-storage';
import RNBlobUtil from 'react-native-blob-util';
import {
  createChatCache,
  loadDrafts,
  loadOutbox,
  loadSeq,
  saveDrafts,
  saveOutbox,
  saveSeq,
  warmChatStore,
  wipe,
} from '../src/messenger/outbox';
import type {Conversation, Message} from '../src/messenger/types';
const {mockRows} = require('../src/messenger/kvStore') as {mockRows: () => Record<string, string>};
// node:sqlite came with Node 22.5: without it these tests are skipped.
const withSqlite = typeof mockRows === 'function' ? describe : describe.skip;

const ME = 'sara@dm.sa';
const P = `messenger.${ME}.`;
const at = (n: number) => new Date(Date.UTC(2026, 10, 1) + n * 60_000).toISOString();
const message = (chat: string, n: number): Message => ({
  id: `${chat}-m${n}`,
  conversationId: chat,
  sender: 'omar@dm.sa',
  kind: 'text',
  body: `message ${n} — رسالة`,
  createdAt: at(n),
  reactions: [],
});
const range = (chat: string, from: number, to: number) =>
  Array.from({length: to - from}, (_, i) => message(chat, from + i));
const conv = (id: string, n: number) =>
  ({
    id,
    kind: 'direct',
    title: '',
    peer: 'omar@dm.sa',
    role: 'member',
    pinned: false,
    archived: false,
    unread: 0,
    memberCount: 2,
    createdAt: at(0),
    last: {id: 'x', sender: 'omar@dm.sa', kind: 'text', at: at(n)},
  }) as unknown as Conversation;
const ids = (list: Message[]) => list.map(m => m.id);

withSqlite('the first start on a build with SQLite', () => {
  beforeEach(async () => {
    // What the older build left in AsyncStorage.
    await AsyncStorage.multiSet([
      [P + 'outbox', JSON.stringify([{clientId: 'q1', conversationId: 'c1', createdAt: at(1), body: 'hi', state: 'queued', attempts: 0}])],
      [P + 'drafts', JSON.stringify({c1: 'half a thought'})],
      [P + 'seq', JSON.stringify(77)],
      [P + 'stickers', '[]'],
      ['messenger.session', '{"user":"sara@dm.sa"}'],
    ]);
  });

  it('moves the saved records in once, and the rest stays in AsyncStorage', async () => {
    await warmChatStore();
    expect(await loadOutbox(ME)).toEqual([expect.objectContaining({clientId: 'q1', body: 'hi'})]);
    expect(await loadDrafts(ME)).toEqual({c1: 'half a thought'});
    expect(await loadSeq(ME)).toBe(77);
    expect((await AsyncStorage.getAllKeys()).sort()).toEqual([P + 'stickers', 'messenger.session']);
    expect(Object.keys(mockRows()).sort()).toEqual([P + 'drafts', P + 'outbox', P + 'seq']);
  });

  it('saves the queue, drafts and the chat cache in SQLite, and reads them back', async () => {
    await saveOutbox(ME, []);
    await saveDrafts(ME, new Map([['c2', 'later']]));
    await saveSeq(ME, 90);
    const cache = createChatCache(ME, Infinity);
    await cache.save({
      convs: new Map([
        ['c1', conv('c1', 300)],
        ['c2', conv('c2', 200)],
      ]),
      threads: new Map([
        ['c1', range('c1', 0, 250)],
        ['c2', range('c2', 0, 30)],
      ]),
      chats: true,
      people: () => [],
      seq: 90,
      writeSeq: true,
    });
    const rows = mockRows();
    expect(Object.keys(rows).filter(k => k.startsWith(P + 'thread.c1')).sort()).toEqual([
      P + 'thread.c1',
      P + 'thread.c1.0',
      P + 'thread.c1.1',
      P + 'thread.c1.2',
    ]);
    expect((await AsyncStorage.getAllKeys()).some(k => k.includes('.thread.'))).toBe(false);
    // A new start reads it from SQLite.
    const again = createChatCache(ME, Infinity);
    const loaded = await again.load();
    expect(ids(loaded!.threads.get('c1')!)).toEqual(ids(range('c1', 200, 250)));
    expect(loaded!.threads.get('c1')![0].body).toBe('message 200 — رسالة');
    expect(ids(await again.loadOlder('c1', 'c1-m200', at(200)))).toEqual(ids(range('c1', 100, 200)));
    expect(loaded!.upTo.get('c1')).toBe(90);
    expect(await loadSeq(ME)).toBe(90);
    expect(await loadDrafts(ME)).toEqual({c2: 'later'});
    expect(await loadOutbox(ME)).toEqual([]);
    // Searching every saved message reads SQLite too.
    let found = 0;
    for await (const list of again.allMessages()) found += list.length;
    expect(found).toBe(280);
  });

  it('signing out wipes the employee’s records in SQLite and in AsyncStorage', async () => {
    (RNBlobUtil.fs as any).unlink = jest.fn(async () => {});
    await warmChatStore();
    await saveSeq(ME, 5);
    await AsyncStorage.setItem(P + 'stickers', '["mine"]');
    await AsyncStorage.setItem('messenger.other@dm.sa.stickers', '["theirs"]');
    await wipe(ME);
    expect(Object.keys(mockRows()).filter(k => k.startsWith(P))).toEqual([]);
    expect(await AsyncStorage.getItem(P + 'stickers')).toBeNull();
    expect(await AsyncStorage.getItem('messenger.other@dm.sa.stickers')).toBe('["theirs"]');
    expect(await loadSeq(ME)).toBe(0);
  });
});
