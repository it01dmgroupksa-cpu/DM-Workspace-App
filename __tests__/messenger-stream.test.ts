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

import {createMessenger} from '../src/messenger/store';

const ME = 'sara@dm.sa';
const originalState = AppState.currentState;
let tickets = 0;
beforeEach(() => {
  jest.useFakeTimers();
  mockStreams.length = 0;
  tickets = 0;
  Object.defineProperty(AppState, 'currentState', {value: 'active', configurable: true});
  mockRelay.mockImplementation(async op => {
    switch (op) {
      case 'bootstrap':
        return {me: {user: ME, name: 'Sara'}, limits: {}, conversations: [], calls: []};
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
