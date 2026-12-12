import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import {AppState} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

// The live stream must not churn. react-native-sse's close() fires the 'close' event
// synchronously, so replacing a stream used to run the old stream's drop handler, which
// queued another reconnect; that reconnect replaced the new, healthy stream the same way:
// a stream every 1-2 s, forever (seen on iPhones and Android in the proxy logs).

const mockRelay = jest.fn<(op: string, data?: any) => Promise<any>>();
jest.mock('../src/messenger/api', () => ({
  relay: (op: string, data?: any) => mockRelay(op, data),
  uploadFile: jest.fn(),
  cancelRemoteUpload: jest.fn(),
  withStatus: (message: string, status: number) =>
    Object.assign(new Error(message), {status}),
}));

type Handler = (e: any) => void;
const mockStreams: MockSource[] = [];
class MockSource {
  handlers: Record<string, Handler[]> = {};
  closed = false;
  constructor(public url: string) {
    mockStreams.push(this);
  }
  addEventListener(type: string, fn: Handler) {
    (this.handlers[type] ||= []).push(fn);
  }
  removeAllEventListeners() {
    this.handlers = {};
  }
  emit(type: string, data: any = {}) {
    for (const fn of this.handlers[type] || []) fn({type, data: JSON.stringify(data)});
  }
  // As react-native-sse: 'close' is dispatched synchronously, then the request aborts.
  close() {
    if (!this.closed) {
      this.closed = true;
      this.emit('close');
    }
  }
}
jest.mock('react-native-sse', () => ({
  __esModule: true,
  default: jest.fn((url: string) => new MockSource(url)),
}));

import {createMessenger, type Messenger} from '../src/messenger/store';
import {createChatCache} from '../src/messenger/outbox';

const ME = 'sara@dm.sa';
const originalState = AppState.currentState;
let tickets = 0;
// The panel's newest change number in bootstrap; undefined: an older panel.
let seqNow: number | undefined;
const calls = (op: string) =>
  mockRelay.mock.calls.filter(([name]) => name === op).map(([, data]) => data);
beforeEach(async () => {
  await AsyncStorage.clear(); // a saved change number would carry over
  mockRelay.mockReset();
  seqNow = undefined;
  jest.useFakeTimers();
  mockStreams.length = 0;
  tickets = 0;
  Object.defineProperty(AppState, 'currentState', {value: 'active', configurable: true});
  mockRelay.mockImplementation(async (op, data) => {
    switch (op) {
      case 'bootstrap':
        return {me: {user: ME, name: 'Sara'}, limits: {}, conversations: [], calls: [], seq: seqNow};
      case 'changes.since':
        return {changes: [], last: data.after, more: false, reset: false};
      case 'stream.ticket':
        tickets += 1;
        return {url: `https://panel/stream?t=${tickets}`};
      case 'conversations.list':
        return {conversations: []};
      default:
        return {};
    }
  });
});
afterEach(() => {
  jest.useRealTimers();
  Object.defineProperty(AppState, 'currentState', {value: originalState, configurable: true});
});

// Runs the clock, answering "ready" on every new stream as the server does.
async function run(ms: number) {
  for (let t = 0; t < ms; t += 250) {
    await jest.advanceTimersByTimeAsync(250);
    for (const s of mockStreams) if (!s.closed && !(s as any).readied) {
      (s as any).readied = true;
      s.emit('ready');
    }
  }
}

describe('live stream', () => {
  it('a second start (Try again) replaces the stream once and then stays connected', async () => {
    const m = createMessenger(ME, () => {});
    await m.start();
    await run(2_000);
    expect(mockStreams).toHaveLength(1);
    await m.start();
    await run(60_000);
    expect(mockStreams.length).toBeLessThanOrEqual(2);
    expect(mockStreams.filter(s => !s.closed)).toHaveLength(1);
    m.stop();
  });

  it('two reconnects at once open one stream, not one each', async () => {
    const m = createMessenger(ME, () => {});
    await m.start();
    await run(2_000);
    await Promise.all([m.start(), m.start()]);
    await run(60_000);
    expect(mockStreams.filter(s => !s.closed)).toHaveLength(1);
    expect(mockStreams.length).toBeLessThanOrEqual(2);
    m.stop();
  });

  it('a dropped stream reconnects once, not again and again', async () => {
    const m = createMessenger(ME, () => {});
    await m.start();
    await run(2_000);
    mockStreams[0].emit('error', {type: 'error'});
    await run(60_000);
    expect(mockStreams).toHaveLength(2);
    expect(mockStreams[1].closed).toBe(false);
    m.stop();
  });
});

describe('resuming the stream after the last change number', () => {
  it('stream URL carries after', async () => {
    // An older panel (no change numbers): the stream opens as before.
    const old = createMessenger(ME, () => {});
    await old.start();
    await run(1_000);
    expect(mockStreams[0].url).not.toMatch(/after=/);
    old.stop();

    mockStreams.length = 0;
    seqNow = 42;
    const m = createMessenger(ME, () => {});
    await m.start();
    await run(1_000);
    expect(mockStreams[0].url).toMatch(/[?&]after=42(&|$)/);
    // Live changes move the number on; the next stream resumes after the newest applied.
    mockStreams[0].emit('message', {type: 'message', message: {id: 'x'}, seq: 43});
    mockStreams[0].emit('read', {type: 'read', conversationId: 'c1', user: 'omar@dm.sa', seq: 44});
    mockStreams[0].emit('typing', {conversationId: 'c1', user: 'omar@dm.sa'});
    expect(m.lastSeq()).toBe(44);
    mockStreams[0].emit('error', {type: 'error'});
    await run(2_000);
    expect(mockStreams).toHaveLength(2);
    expect(mockStreams[1].url).toMatch(/[?&]after=44(&|$)/);
    m.stop();
  });

  it('ready on a resumed stream does not show syncing', async () => {
    seqNow = 42;
    let shown = false;
    const seen: {m?: Messenger} = {};
    const m = createMessenger(ME, () => {
      const s = seen.m?.state;
      if (s && s.syncing && (s.recovering || s.cached)) shown = true;
    });
    seen.m = m;
    await m.start();
    await run(2_000);
    expect(m.state.connection).toBe('online');
    // The stream dropped and came back, resuming: what it missed was replayed before "ready".
    mockStreams[0].emit('error', {type: 'error'});
    await run(5_000);
    expect(mockStreams).toHaveLength(2);
    expect(m.state.connection).toBe('online');
    expect(shown).toBe(false);
    expect(m.state.syncing).toBe(false);
    expect(m.state.recovering).toBe(false);
    expect(calls('conversations.list')).toHaveLength(0);
    m.stop();
  });

  it('a reset on the stream runs the exact catch-up from the last number, then resumes after it', async () => {
    seqNow = 42;
    const m = createMessenger(ME, () => {});
    await m.start();
    await run(1_000);
    mockRelay.mockClear();
    mockStreams[0].emit('reset');
    await run(1_000);
    expect(calls('changes.since')[0]).toEqual({after: 42});
    expect(calls('conversations.list')).toHaveLength(0);
    expect(m.lastSeq()).toBe(42);
    expect(mockStreams[0].closed).toBe(true);
    expect(mockStreams).toHaveLength(2);
    expect(mockStreams[1].url).toMatch(/[?&]after=42(&|$)/);
    m.stop();
  });
});

describe('numbered changes on the stream that name a chat', () => {
  const OMAR = 'omar@dm.sa';
  const chat = (id: string, kind: 'direct' | 'group') => ({
    id, kind, title: id, role: 'member', pinned: false, archived: false, unread: 0,
    memberCount: kind === 'group' ? 5 : 2, createdAt: '2026-11-01T00:00:00.000Z',
  });
  let chats: any[] = [];
  let getFails = false;
  beforeEach(() => {
    seqNow = 42;
    getFails = false;
    chats = [chat('g1', 'group'), chat('d1', 'direct')];
    const base = mockRelay.getMockImplementation()!;
    mockRelay.mockImplementation(async (op, data) => {
      switch (op) {
        case 'bootstrap':
          return {me: {user: ME, name: 'Sara'}, limits: {}, conversations: chats, calls: [], seq: seqNow};
        case 'conversations.get': {
          if (getFails) throw Object.assign(new Error('No connection.'), {status: 0});
          const c = chats.find(x => x.id === data.conversationId);
          if (!c) throw Object.assign(new Error('Not found.'), {status: 404});
          return {conversation: c};
        }
        case 'messages.list':
          return {messages: [], more: false, newer: false};
        default:
          return base(op, data);
      }
    });
  });
  async function online() {
    const m = createMessenger(ME, () => {});
    await m.start();
    await run(1_000);
    mockRelay.mockClear();
    return m;
  }

  it('a burst of replayed group read receipts makes one request', async () => {
    const m = await online();
    for (let n = 43; n <= 92; n++)
      mockStreams[0].emit('read', {type: 'read', conversationId: 'g1', user: OMAR, readAt: 'x', seq: n});
    expect(m.lastSeq()).toBe(42); // not before the chat was asked for
    await jest.advanceTimersByTimeAsync(300);
    expect(calls('conversations.get')).toEqual([{conversationId: 'g1'}]);
    expect(m.lastSeq()).toBe(92);
    m.stop();
  });

  it("a message in a chat the phone doesn't have: asked for once, the number moves only once it came", async () => {
    const m = await online();
    chats = [...chats, chat('n1', 'direct')];
    getFails = true;
    const message = {id: 'x1', conversationId: 'n1', sender: OMAR, kind: 'text', body: 'hi', createdAt: '2026-12-12T09:00:00.000Z', reactions: []};
    mockStreams[0].emit('message', {type: 'message', message, seq: 43});
    mockStreams[0].emit('message', {type: 'message', message: {...message, id: 'x2'}, seq: 44});
    await jest.advanceTimersByTimeAsync(300);
    expect(calls('conversations.get')).toHaveLength(1);
    expect(m.convs.has('n1')).toBe(false);
    expect(m.lastSeq()).toBe(42);
    getFails = false;
    await jest.advanceTimersByTimeAsync(5_000);
    expect(m.convs.has('n1')).toBe(true);
    expect(m.lastSeq()).toBe(44);
    m.stop();
  });

  it('a conversation change asks for the chat, and for its messages when the phone holds them', async () => {
    const m = await online();
    await m.loadMessages('d1');
    mockRelay.mockClear();
    mockStreams[0].emit('conversation', {type: 'conversation', conversationId: 'd1', seq: 43});
    mockStreams[0].emit('conversation', {type: 'conversation', conversationId: 'd1', seq: 44});
    mockStreams[0].emit('conversation', {type: 'conversation', conversationId: 'g1', seq: 45});
    await jest.advanceTimersByTimeAsync(300);
    expect(calls('conversations.get').map(d => d.conversationId).sort()).toEqual(['d1', 'g1']);
    expect(calls('messages.list').map(d => d.conversationId)).toEqual(['d1']); // g1 isn't held
    expect(m.lastSeq()).toBe(45);
    m.stop();
  });

  it('a message deleted for me on another device leaves this phone, and an edit to it later does not bring it back', async () => {
    const m = await online();
    const msg = {
      id: 'x1', conversationId: 'd1', sender: OMAR, kind: 'text', body: 'secret',
      createdAt: '2026-12-13T00:00:00.000Z', reactions: [],
    } as any;
    m.receive(msg);
    expect(m.thread('d1').list.map(x => x.id)).toEqual(['x1']);
    mockRelay.mockClear();
    const hidden = {id: 'x1', createdAt: msg.createdAt};
    mockStreams[0].emit('conversation', {type: 'conversation', conversationId: 'd1', hidden, seq: 43});
    expect(m.thread('d1').list).toEqual([]);
    await jest.advanceTimersByTimeAsync(300);
    // Its row is asked for (the preview may change), not its messages.
    expect(calls('conversations.get').map(d => d.conversationId)).toEqual(['d1']);
    expect(calls('messages.list')).toEqual([]);
    expect(m.lastSeq()).toBe(43);
    mockStreams[0].emit('message', {type: 'message', message: {...msg, editedAt: '2026-12-13T00:05:00.000Z'}, seq: 44});
    expect(m.thread('d1').list).toEqual([]);
    m.stop();
  });

  it('about hourly the 5-minute check is the full catch-up', async () => {
    const m = await online();
    await jest.advanceTimersByTimeAsync(55 * 60_000);
    expect(calls('conversations.list')).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(5 * 60_000 + 1_000);
    expect(calls('conversations.list')).toHaveLength(1);
    expect(m.lastSeq()).toBe(42);
    m.stop();
  });
});

describe('saved history and the full catch-up', () => {
  const P = `messenger.${ME}.`;
  const at = (n: number) => new Date(Date.UTC(2026, 10, 1) + n * 60_000).toISOString();
  const message = (n: number) => ({
    id: `m-${n}`,
    conversationId: 'c1',
    sender: 'omar@dm.sa',
    kind: 'text' as const,
    body: `message ${n}`,
    createdAt: at(n),
    reactions: [],
  });
  const range = (from: number, to: number) =>
    Array.from({length: to - from}, (_, i) => message(from + i));
  const c1 = {
    id: 'c1', kind: 'direct' as const, title: '', peer: 'omar@dm.sa', role: 'member' as const,
    pinned: false, archived: false, unread: 0, memberCount: 2, createdAt: at(0),
    last: {id: 'm-249', sender: 'omar@dm.sa', kind: 'text', at: at(249)},
  };
  let refuse = false;
  // How changes.since answers otherwise; null: the base server (nothing new).
  let since: ((after: number) => any) | null = null;
  let listFails = false;
  // c1's row as conversations.list gives it, and whether conversations.list fails.
  let row: typeof c1 = c1;
  let chatListFails = false;
  beforeEach(async () => {
    seqNow = 42;
    refuse = false;
    since = null;
    listFails = false;
    row = c1;
    chatListFails = false;
    // c1's last 250 messages on the phone, in 3 chunks, whole up to change 42, and that number.
    await createChatCache(ME, Infinity).save({
      convs: new Map([['c1', c1]]),
      threads: new Map([['c1', range(0, 250)]]),
      chats: true,
      people: () => [],
      seq: 42,
      writeSeq: true,
    });
    const base = mockRelay.getMockImplementation()!;
    mockRelay.mockImplementation(async (op, data) => {
      switch (op) {
        case 'bootstrap':
          return {me: {user: ME, name: 'Sara'}, limits: {}, conversations: [c1], calls: [], seq: seqNow};
        case 'conversations.list':
          if (chatListFails) throw Object.assign(new Error('No connection.'), {status: 0});
          return {conversations: [row], seq: seqNow};
        case 'changes.since':
          if (refuse)
            throw Object.assign(new Error('This messenger operation is not available'), {status: 403});
          return since ? since(data.after) : base(op, data);
        case 'messages.list':
          if (listFails) throw Object.assign(new Error('No connection.'), {status: 0});
          return {messages: range(200, 250), more: true, newer: false};
        case 'conversations.get':
          return {conversation: c1};
        default:
          return base(op, data);
      }
    });
  });
  const saved = async (chunk: string) => AsyncStorage.getItem(`${P}thread.c1.${chunk}`);

  it('the hourly full catch-up keeps saved history while exact changes work', async () => {
    const m = createMessenger(ME, () => {});
    await m.start();
    await run(1_000);
    mockRelay.mockClear();
    await jest.advanceTimersByTimeAsync(60 * 60_000 + 1_000);
    expect(calls('conversations.list')).toHaveLength(1);
    expect(calls('changes.since').length).toBeGreaterThan(0);
    expect(await saved('0')).not.toBeNull();
    expect(await saved('1')).not.toBeNull();
    expect(await saved('2')).not.toBeNull();
    m.stop();
  });

  // The newest stream, answering "ready".
  const live = async () => {
    await run(1_000);
    return mockStreams.filter(s => !s.closed).at(-1)!;
  };

  it('the hourly full catch-up keeps saving a chat whose newest message is the one its row names', async () => {
    const m = createMessenger(ME, () => {});
    await m.start();
    await run(1_000);
    expect(m.thread('c1').stale).toBe(false);
    mockRelay.mockClear();
    await jest.advanceTimersByTimeAsync(60 * 60_000 + 1_000);
    expect(calls('conversations.list')).toHaveLength(1);
    expect(m.thread('c1').stale).toBe(false);
    (await live()).emit('message', {message: message(250), seq: 43});
    await jest.advanceTimersByTimeAsync(3_000);
    expect(await chunk('2')).toEqual(range(200, 251).map(x => x.id));
    m.stop();
  });

  it('the hourly full catch-up leaves a chat stale when its row names a newer message', async () => {
    const m = createMessenger(ME, () => {});
    await m.start();
    await run(1_000);
    row = {...c1, last: {id: 'm-260', sender: 'omar@dm.sa', kind: 'text', at: at(260)}};
    mockRelay.mockClear();
    await jest.advanceTimersByTimeAsync(60 * 60_000 + 1_000);
    expect(calls('conversations.list')).toHaveLength(1);
    expect(m.thread('c1').stale).toBe(true);
    (await live()).emit('message', {message: message(261), seq: 43});
    await jest.advanceTimersByTimeAsync(3_000);
    expect(await chunk('2')).toEqual(range(200, 250).map(x => x.id)); // not saved with a gap
    m.stop();
  });

  it('a refusal whose full catch-up fails: saved history is reset already, and changes are asked for again', async () => {
    refuse = true;
    chatListFails = true;
    const m = await started(); // changes.since refused; the chat list can't be read
    expect(calls('changes.since')).toEqual([{after: 42}]);
    expect(calls('conversations.list')).toHaveLength(1);
    // Reset before the chat list was asked for: nothing unverified can be stamped as whole.
    expect(await saved('0')).toBeNull();
    expect(await saved('1')).toBeNull();
    await jest.advanceTimersByTimeAsync(3_000);
    expect((await stamp()).c1).toBe(0);
    // The full catch-up didn't work: no 30 minutes of full catch-ups, changes are asked for.
    refuse = false;
    chatListFails = false;
    mockRelay.mockClear();
    await m.resync();
    expect(calls('changes.since')).toHaveLength(1);
    m.stop();
  });

  it('a full catch-up because changes.since is refused resets saved history', async () => {
    refuse = true;
    const m = createMessenger(ME, () => {});
    await m.start();
    await run(1_000);
    expect(calls('changes.since')).toEqual([{after: 42}]);
    expect(calls('conversations.list').length).toBeGreaterThan(0);
    expect(await saved('0')).toBeNull();
    expect(await saved('1')).toBeNull();
    expect(await saved('2')).not.toBeNull(); // the newest chunk shows until the chat reloads
    m.stop();
  });

  it('a start without a saved number resets saved history', async () => {
    await AsyncStorage.removeItem(P + 'seq');
    const m = createMessenger(ME, () => {});
    await m.start();
    await run(1_000);
    // Nothing to catch up from: the panel's number is taken (the stream's quiet check after
    // "ready" starts from it).
    expect(m.lastSeq()).toBe(42);
    expect(calls('changes.since').every(d => d.after === 42)).toBe(true);
    expect(await saved('0')).toBeNull();
    expect(await saved('1')).toBeNull();
    expect(await saved('2')).not.toBeNull();
    m.stop();
  });

  const manifest = async () => JSON.parse((await AsyncStorage.getItem(`${P}thread.c1`))!);
  const stamp = async () => JSON.parse((await AsyncStorage.getItem(`${P}chats`))!).upTo || {};
  const chunk = async (id: string) =>
    JSON.parse((await AsyncStorage.getItem(`${P}thread.c1.${id}`))!).map((x: any) => x.id);
  // Starts, and lets the stream open without answering "ready" yet.
  async function started() {
    const m = createMessenger(ME, () => {});
    await m.start();
    await jest.advanceTimersByTimeAsync(0);
    return m;
  }

  it('a cold-start catch-up stopped at the page cap keeps its own number, not the panel\'s', async () => {
    seqNow = 100_000;
    since = after => ({changes: [], last: after + 1, more: true, reset: false});
    const m = await started();
    expect(calls('changes.since')).toHaveLength(40);
    expect(m.lastSeq()).toBe(82); // 42 + 40 pages, not 100,000
    expect(mockStreams[0].url).toMatch(/after=82(&|$)/);
    expect(m.thread('c1').stale).toBe(true); // not known to be whole
    expect(await saved('0')).not.toBeNull();
    m.stop();
  });

  it('a changes.since that fails on the network keeps saved history and the saved number', async () => {
    since = () => {
      throw Object.assign(new Error('Bad gateway'), {status: 502});
    };
    const m = await started();
    expect(calls('changes.since')).toEqual([{after: 42}]);
    expect(calls('conversations.list')).toHaveLength(0);
    expect(m.lastSeq()).toBe(42);
    expect(mockStreams[0].url).toMatch(/after=42(&|$)/);
    expect(await saved('0')).not.toBeNull();
    expect(await saved('1')).not.toBeNull();
    expect(m.thread('c1').stale).toBe(true);
    m.stop();
  });

  it('after a complete cold-start catch-up, a new message in a chat not opened is saved', async () => {
    since = after =>
      after === 42
        ? {
            changes: [{type: 'message', message: message(250), seq: 43}],
            last: 43,
            more: false,
            reset: false,
          }
        : {changes: [], last: after, more: false, reset: false};
    const m = createMessenger(ME, () => {});
    await m.start();
    await run(1_000);
    expect(m.thread('c1').stale).toBe(false); // its newest chunk and every change after it
    mockStreams[0].emit('message', {message: message(251), seq: 44});
    await jest.advanceTimersByTimeAsync(3_000);
    const {chunks} = await manifest();
    expect(chunks.map((c: any) => c.id)).toEqual(['0', '1', '2']);
    expect(await chunk('2')).toEqual(range(200, 252).map(x => x.id));
    expect((await stamp()).c1).toBe(44); // whole up to the change just applied
    m.stop();
  });

  it('a chat whose saved copy is whole only up to an older number stays stale', async () => {
    // Saved while its list wasn't being saved any more: stamped 30, the number saved is 42.
    const list = JSON.parse((await AsyncStorage.getItem(`${P}chats`))!);
    await AsyncStorage.setItem(`${P}chats`, JSON.stringify({...list, upTo: {c1: 30}}));
    const m = createMessenger(ME, () => {});
    await m.start();
    await run(1_000);
    expect(m.thread('c1').stale).toBe(true);
    mockStreams[0].emit('message', {message: message(250), seq: 43});
    await jest.advanceTimersByTimeAsync(3_000);
    expect(await chunk('2')).toEqual(range(200, 250).map(x => x.id)); // not saved with a gap
    expect((await stamp()).c1).toBe(30);
    m.stop();
  });

  // One app start: started, settled, the saves done, stopped.
  async function session(during?: (m: Messenger) => Promise<void> | void) {
    const m = createMessenger(ME, () => {});
    await m.start();
    await run(1_000);
    await during?.(m);
    await jest.advanceTimersByTimeAsync(3_000);
    m.stop();
    return m;
  }
  const seqSaved = async () => Number(await AsyncStorage.getItem(`${P}seq`));

  it("after a start without a saved number, the next start doesn't trust the kept chunk", async () => {
    await AsyncStorage.removeItem(`${P}seq`); // every phone's first start after this update
    seqNow = 100; // m-250..m-299 came meanwhile, before change 100
    const first = await session();
    expect(first.thread('c1').stale).toBe(true);
    expect(await seqSaved()).toBe(100);
    expect((await stamp()).c1).toBe(0);
    expect(await saved('0')).toBeNull(); // the reset kept only the newest chunk

    seqNow = 101;
    since = after =>
      after === 100
        ? {changes: [{type: 'message', message: message(300), seq: 101}], last: 101, more: false, reset: false}
        : {changes: [], last: after, more: false, reset: false};
    const second = await session();
    expect(second.thread('c1').stale).toBe(true); // complete catch-up, but not whole up to 100
    expect(await chunk('2')).toEqual(range(200, 250).map(x => x.id)); // no m-300 after m-249
  });

  it('after a reset catch-up, the next start does not trust the kept chunk', async () => {
    seqNow = 100;
    since = () => ({changes: [], last: 0, more: false, reset: true});
    const first = await session();
    expect(calls('conversations.list').length).toBeGreaterThan(0);
    expect(first.thread('c1').stale).toBe(true);
    expect(await seqSaved()).toBe(100);
    expect((await stamp()).c1).toBe(0);

    seqNow = 101;
    since = after =>
      after === 100
        ? {changes: [{type: 'message', message: message(300), seq: 101}], last: 101, more: false, reset: false}
        : {changes: [], last: after, more: false, reset: false};
    const second = await session();
    expect(second.thread('c1').stale).toBe(true);
    expect(await chunk('2')).toEqual(range(200, 250).map(x => x.id));
  });

  it('a chat made stale again during the cold-start catch-up stays stale', async () => {
    // A conversation change for c1 (a clear, members) whose reload fails.
    listFails = true;
    since = after =>
      after === 42
        ? {changes: [{type: 'conversation', conversationId: 'c1', seq: 43}], last: 43, more: false, reset: false}
        : {changes: [], last: after, more: false, reset: false};
    const m = createMessenger(ME, () => {});
    await m.start();
    await run(1_000);
    expect(calls('messages.list').length).toBeGreaterThan(0);
    expect(m.lastSeq()).toBe(43);
    expect(m.thread('c1').stale).toBe(true);
    mockStreams[0].emit('message', {message: message(250), seq: 44});
    await jest.advanceTimersByTimeAsync(3_000);
    expect(await chunk('2')).toEqual(range(200, 250).map(x => x.id)); // the old list isn't saved
    m.stop();
  });

  const relayed = () =>
    Object.assign(new Error('The ERPNext operation could not be completed.'), {status: 417});

  it('the panel failing 3 times in a row counts as a refusal: the full catch-up', async () => {
    since = () => {
      throw relayed();
    };
    const m = await started(); // the cold-start catch-up: 1
    await m.resync(); // 2
    expect(calls('conversations.list')).toHaveLength(0);
    expect(await saved('0')).not.toBeNull();
    expect(await m.resync()).toBe(true); // 3: the full catch-up
    expect(calls('changes.since')).toHaveLength(3);
    expect(calls('conversations.list')).toHaveLength(1);
    expect(await saved('0')).toBeNull(); // changes were skipped: saved history can't be trusted
    expect(await saved('1')).toBeNull();
    // Refused for a while: full catch-ups, without asking for changes.
    mockRelay.mockClear();
    await m.resync();
    expect(calls('changes.since')).toHaveLength(0);
    expect(calls('conversations.list')).toHaveLength(1);
    m.stop();
  });

  it('an answer between the failures starts the count again', async () => {
    const script = ['fail', 'ok', 'fail', 'fail', 'ok', 'fail', 'fail', 'fail'];
    let n = 0;
    since = after => {
      if (script[n++] === 'fail') throw relayed();
      return {changes: [], last: after, more: false, reset: false};
    };
    const m = await started(); // fail
    for (let i = 0; i < 6; i++) await m.resync(); // ok, fail, fail, ok, fail, fail
    expect(calls('changes.since')).toHaveLength(7);
    expect(calls('conversations.list')).toHaveLength(0);
    expect(await saved('0')).not.toBeNull();
    await m.resync(); // the third in a row
    expect(calls('conversations.list')).toHaveLength(1);
    m.stop();
  });

  it('the panel failing for 15 minutes counts as a refusal too', async () => {
    since = () => {
      throw relayed();
    };
    const m = await started(); // 1
    jest.setSystemTime(Date.now() + 15 * 60_000);
    await m.resync(); // 2, but 15 minutes after the first
    expect(calls('changes.since')).toHaveLength(2);
    expect(calls('conversations.list')).toHaveLength(1);
    m.stop();
  });

  it('without a network the failures are not counted', async () => {
    const NetInfo = require('@react-native-community/netinfo');
    const listen = NetInfo.addEventListener as jest.Mock<any>;
    since = () => {
      throw relayed();
    };
    const m = await started(); // 1
    const report = listen.mock.calls.at(-1)![0] as (info: any) => void;
    report({isConnected: false, isInternetReachable: false, type: 'none'});
    await m.resync();
    await m.resync();
    expect(calls('conversations.list')).toHaveLength(0);
    m.stop();
  });

  it('going offline starts the count of panel failures again', async () => {
    const NetInfo = require('@react-native-community/netinfo');
    since = () => {
      throw relayed();
    };
    const m = await started(); // 1
    await m.resync(); // 2
    const report = (NetInfo.addEventListener as jest.Mock<any>).mock.calls.at(-1)![0] as (
      info: any,
    ) => void;
    report({isConnected: false, isInternetReachable: false, type: 'none'});
    report({isConnected: true, isInternetReachable: true, type: 'wifi'}); // its catch-up: 1
    await jest.advanceTimersByTimeAsync(0);
    await m.resync(); // 2
    expect(calls('changes.since')).toHaveLength(4);
    expect(calls('conversations.list')).toHaveLength(0);
    await m.resync(); // 3 in a row
    expect(calls('conversations.list')).toHaveLength(1);
    m.stop();
  });

  it('going to the background starts the count of panel failures again', async () => {
    let appStateChange: (state: string) => void = () => {};
    // The React Native mock's own jest.fn: its implementation is put back afterwards.
    const listen = AppState.addEventListener as unknown as jest.Mock<any>;
    const before = listen.getMockImplementation();
    listen.mockImplementation((_: string, fn: (state: string) => void) => {
      appStateChange = fn;
      return {remove: () => {}};
    });
    since = () => {
      throw relayed();
    };
    const m = await started(); // 1
    await m.resync(); // 2
    appStateChange('background');
    appStateChange('active'); // its catch-up: 1
    await jest.advanceTimersByTimeAsync(0);
    await m.resync(); // 2
    expect(calls('changes.since')).toHaveLength(4);
    expect(calls('conversations.list')).toHaveLength(0);
    await m.resync(); // 3 in a row
    expect(calls('conversations.list')).toHaveLength(1);
    m.stop();
    listen.mockImplementation(before ?? (() => ({remove: () => {}})));
  });

  it('a reset on the stream after a long time away: the exact catch-up, saved history kept', async () => {
    const m = createMessenger(ME, () => {});
    await m.start();
    await run(1_000);
    expect(m.lastSeq()).toBe(42);
    // More than the stream replays: changes.since brings them all.
    seqNow = 2_500;
    since = after =>
      after === 42
        ? {changes: [{type: 'message', message: message(250), seq: 43}], last: 2_500, more: false, reset: false}
        : {changes: [], last: after, more: false, reset: false};
    mockRelay.mockClear();
    mockStreams[0].emit('reset');
    await run(1_000);
    expect(calls('changes.since')[0]).toEqual({after: 42});
    expect(calls('conversations.list')).toHaveLength(0);
    expect(m.lastSeq()).toBe(2_500);
    expect(await saved('0')).not.toBeNull(); // no reset of saved history
    expect(await saved('1')).not.toBeNull();
    expect(m.thread('c1').list.at(-1)?.id).toBe('m-250');
    expect(mockStreams[0].closed).toBe(true);
    expect(mockStreams).toHaveLength(2);
    expect(mockStreams[1].url).toMatch(/[?&]after=2500(&|$)/);
    m.stop();
  });

  it('a reset on the stream that changes.since confirms runs the full catch-up', async () => {
    const m = createMessenger(ME, () => {});
    await m.start();
    await run(1_000);
    seqNow = 100;
    since = after =>
      after === 42
        ? {changes: [], last: 0, more: false, reset: true}
        : {changes: [], last: after, more: false, reset: false};
    mockRelay.mockClear();
    mockStreams[0].emit('reset');
    await run(1_000);
    expect(calls('changes.since')[0]).toEqual({after: 42});
    expect(calls('conversations.list')).toHaveLength(1);
    expect(await saved('0')).toBeNull();
    expect(await saved('1')).toBeNull();
    expect(m.lastSeq()).toBe(100);
    expect(mockStreams[1].url).toMatch(/[?&]after=100(&|$)/);
    m.stop();
  });

  it("a reset on the stream whose catch-up fails keeps saved history and tries again later", async () => {
    const m = createMessenger(ME, () => {});
    await m.start();
    await run(1_000);
    since = () => {
      throw Object.assign(new Error('No connection.'), {status: 0});
    };
    mockRelay.mockClear();
    mockStreams[0].emit('reset');
    await jest.advanceTimersByTimeAsync(0);
    expect(calls('conversations.list')).toHaveLength(0);
    expect(m.lastSeq()).toBe(42);
    expect(await saved('0')).not.toBeNull();
    expect(mockStreams).toHaveLength(1); // not at once
    await run(2_000);
    expect(mockStreams).toHaveLength(2); // as after a drop
    expect(mockStreams[1].url).toMatch(/[?&]after=42(&|$)/);
    m.stop();
  });

  it('a full catch-up that skipped changes marks the open chat stale when it cannot reload', async () => {
    const m = createMessenger(ME, () => {});
    await m.start();
    await run(1_000);
    m.setActive('c1');
    await m.loadMessages('c1');
    expect(m.thread('c1').stale).toBeFalsy();
    refuse = true;
    listFails = true;
    await m.resync();
    expect(calls('conversations.list').length).toBeGreaterThan(0);
    expect(m.thread('c1').stale).toBe(true); // not saved with what it may miss
    m.stop();
  });

  it("the panel's own failure, relayed by ERP, keeps saved history and the saved number", async () => {
    since = () => {
      throw Object.assign(new Error('The ERPNext operation could not be completed.'), {status: 417});
    };
    const m = await started();
    expect(calls('changes.since')).toEqual([{after: 42}]);
    expect(calls('conversations.list')).toHaveLength(0);
    expect(m.lastSeq()).toBe(42);
    expect(mockStreams[0].url).toMatch(/after=42(&|$)/);
    expect(await saved('0')).not.toBeNull();
    expect(await saved('1')).not.toBeNull();
    m.stop();
  });
});
