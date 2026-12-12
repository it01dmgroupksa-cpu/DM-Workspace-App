import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import {AppState} from 'react-native';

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

const ME = 'sara@dm.sa';
const originalState = AppState.currentState;
let tickets = 0;
// The panel's newest change number in bootstrap; undefined: an older panel.
let seqNow: number | undefined;
const calls = (op: string) =>
  mockRelay.mock.calls.filter(([name]) => name === op).map(([, data]) => data);
beforeEach(() => {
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

  it('a reset on the stream runs the full catch-up', async () => {
    seqNow = 42;
    const m = createMessenger(ME, () => {});
    await m.start();
    await run(1_000);
    expect(calls('conversations.list')).toHaveLength(0);
    mockStreams[0].emit('reset');
    await run(1_000);
    expect(calls('conversations.list')).toHaveLength(1);
    m.stop();
  });
});
