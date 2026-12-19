import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {AppState} from 'react-native';
import NetInfo from '@react-native-community/netinfo';

// The connection and what the phone keeps: saving only what changed, backing off while the
// live stream fails, noticing a stream that went silent, and the directory kept on the phone.

const mockRelay = jest.fn<(op: string, data?: any) => Promise<any>>();
jest.mock('../src/messenger/api', () => ({
  relay: (op: string, data?: any) => mockRelay(op, data),
  uploadFile: jest.fn(),
  cancelRemoteUpload: jest.fn(),
  withStatus: (message: string, status: number) => Object.assign(new Error(message), {status}),
}));

type Handler = (e: any) => void;
const mockStreams: MockSource[] = [];
// As react-native-sse 1.2.1: everything the panel writes, heartbeats included, goes through
// _handleEvent; a comment (": ping") dispatches no event.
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
    (this as any)._handleEvent(`event: ${type}\n\n`);
    for (const fn of this.handlers[type] || []) fn({type, data: JSON.stringify(data)});
  }
  beat() {
    (this as any)._handleEvent(': ping\n\n');
  }
  _handleEvent(_response: string) {}
  close() {
    if (!this.closed) {
      this.closed = true;
      for (const fn of this.handlers.close || []) fn({type: 'close'});
    }
  }
}
jest.mock('react-native-sse', () => ({
  __esModule: true,
  default: jest.fn((url: string) => new MockSource(url)),
}));

import {createMessenger, stepDelay} from '../src/messenger/store';
import {bubbleSizes} from '../src/messenger/components/bubbleSizes';

const ME = 'sara@dm.sa';
const P = `messenger.${ME}.`;
const offline = () => Object.assign(new Error('No connection.'), {status: 0});
const at = (n: number) => new Date(Date.UTC(2026, 11, 1, 9, n)).toISOString();
const conv = (id: string, peer: string, n: number) => ({
  id,
  kind: 'direct',
  title: '',
  peer,
  role: 'member',
  pinned: false,
  archived: false,
  unread: 0,
  memberCount: 2,
  createdAt: at(0),
  last: {id: `${id}-m${n}`, sender: peer, kind: 'text', body: 'hi', at: at(n)},
});
const msg = (c: string, sender: string, n: number) => ({
  id: `${c}-m${n}`,
  conversationId: c,
  sender,
  kind: 'text' as const,
  body: `hello ${n}`,
  createdAt: at(n),
  reactions: [],
});
let streamWorks = true;
let directory: any[] = [];
function server() {
  mockRelay.mockImplementation(async (op, data) => {
    switch (op) {
      case 'bootstrap':
        return {
          me: {user: ME, name: 'Sara'},
          limits: {},
          conversations: [conv('c1', 'omar@dm.sa', 2), conv('c2', 'mona@dm.sa', 1)],
          calls: [],
        };
      case 'stream.ticket':
        if (!streamWorks) throw offline();
        return {url: `https://panel/stream?t=${mockStreams.length + 1}`};
      case 'conversations.list':
        return {conversations: [conv('c1', 'omar@dm.sa', 2), conv('c2', 'mona@dm.sa', 1)]};
      case 'messages.list': {
        const c = data.conversationId;
        const peer = c === 'c1' ? 'omar@dm.sa' : 'mona@dm.sa';
        return {messages: [msg(c, peer, 1), msg(c, peer, c === 'c1' ? 2 : 1)].filter((m, i, l) => l.findIndex(x => x.id === m.id) === i), more: false};
      }
      case 'directory':
        return {people: directory};
      case 'presence':
        return {lastSeen: {'omar@dm.sa': new Date().toISOString()}};
      case 'messages.pins':
        return {pins: []};
      default:
        return {};
    }
  });
}
const flush = async () => {
  for (let i = 0; i < 200; i++) await Promise.resolve();
};
const calls = (op: string) => mockRelay.mock.calls.filter(([name]) => name === op).length;
// The app going to the background and back, and the phone's network changing.
let appStateChange: (state: string) => void = () => {};
const netChange = (info: any) => {
  const listener = (NetInfo.addEventListener as unknown as jest.Mock).mock.calls.at(-1)![0] as (i: any) => void;
  listener(info);
};
const originalState = AppState.currentState;
let setItem: jest.SpiedFunction<typeof AsyncStorage.setItem>;
let removeItem: jest.SpiedFunction<typeof AsyncStorage.removeItem>;
const written = () => [
  ...setItem.mock.calls.map(([key]) => String(key).slice(P.length)),
  ...removeItem.mock.calls.map(([key]) => '-' + String(key).slice(P.length)),
].sort();

beforeEach(async () => {
  jest.useFakeTimers({doNotFake: ['nextTick', 'setImmediate']});
  Object.defineProperty(AppState, 'currentState', {value: 'active', configurable: true});
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, fn: any) => {
    appStateChange = fn;
    return {remove: () => {}};
  }) as any);
  await AsyncStorage.clear();
  setItem = jest.spyOn(AsyncStorage, 'setItem');
  removeItem = jest.spyOn(AsyncStorage, 'removeItem');
  mockStreams.length = 0;
  mockRelay.mockReset();
  streamWorks = true;
  directory = [
    {user: 'omar@dm.sa', employee: 'E1', name: 'Omar Khan'},
    {user: 'mona@dm.sa', employee: 'E2', name: 'Mona Ali'},
  ];
  server();
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  Object.defineProperty(AppState, 'currentState', {value: originalState, configurable: true});
});

// Starts Messenger with a live stream that answered "ready", both chats loaded and saved.
async function ready() {
  const m = createMessenger(ME, () => {});
  await m.start();
  await flush();
  mockStreams.at(-1)!.emit('ready');
  await flush();
  await m.loadMessages('c1');
  await m.loadMessages('c2');
  await jest.advanceTimersByTimeAsync(3000);
  await flush();
  return m;
}

describe('saving chats on the phone', () => {
  it('writes only the records that changed, and nothing for typing or last seen', async () => {
    const m = await ready();
    expect(written()).toEqual(expect.arrayContaining(['chats', 'thread.c1', 'thread.c2']));

    // Nothing changed at all: nothing is written, even after a catch-up.
    setItem.mockClear();
    removeItem.mockClear();
    await m.resync();
    // The full catch-up left the chats not open stale (their saved copies wait until they are
    // reloaded): c1 is opened again, and reads the same. This panel has no change numbers, so
    // the catch-up skipped changes: c2's manifest now says its saved copy is replaced by its
    // next reload (kept on the phone in case the app stops first). No message is written.
    await m.loadMessages('c1');
    await jest.advanceTimersByTimeAsync(3000);
    await flush();
    expect(written()).toEqual(['thread.c2']);
    expect(JSON.parse((await AsyncStorage.getItem(P + 'thread.c2'))!).replace).toBe(true);
    expect(JSON.parse((await AsyncStorage.getItem(P + 'thread.c1'))!).replace).toBeUndefined();
    setItem.mockClear();
    removeItem.mockClear();

    // A new message in c1: the chat list and c1's newest chunk (and its manifest); c2 stays
    // as it is.
    m.receive(msg('c1', 'omar@dm.sa', 3));
    await jest.advanceTimersByTimeAsync(3000);
    await flush();
    expect(written()).toEqual(['chats', 'thread.c1', 'thread.c1.0']);

    // Typing and last seen only redraw.
    setItem.mockClear();
    mockStreams.at(-1)!.emit('typing', {conversationId: 'c1', user: 'omar@dm.sa'});
    await m.refreshPresence(['omar@dm.sa']);
    await jest.advanceTimersByTimeAsync(6000);
    await flush();
    expect(written()).toEqual([]);
    m.stop();
  });

  it('saves at once when the app goes to the background', async () => {
    const m = await ready();
    setItem.mockClear();
    m.receive(msg('c2', 'mona@dm.sa', 4));
    appStateChange('background');
    await flush();
    expect(written()).toEqual(['chats', 'thread.c2', 'thread.c2.0']);
    m.stop();
  });

  it('the next start reads what was saved, and drops messages left behind by older versions', async () => {
    await AsyncStorage.setItem(P + 'thread.gone', JSON.stringify([msg('gone', 'x@dm.sa', 1)]));
    const m = await ready();
    m.receive(msg('c1', 'omar@dm.sa', 3));
    await jest.advanceTimersByTimeAsync(3000);
    await flush();
    m.stop();
    expect(await AsyncStorage.getItem(P + 'thread.gone')).toBeNull();

    mockRelay.mockRejectedValue(offline()); // the server doesn't answer: the saved copy shows
    const again = createMessenger(ME, () => {});
    await again.start();
    await flush();
    expect(again.state.cached).toBe(true);
    expect(again.threads.get('c1')!.list.map(x => x.id)).toEqual(['c1-m1', 'c1-m2', 'c1-m3']);
    expect(again.threads.get('c2')!.list.map(x => x.id)).toEqual(['c2-m1']);
    again.stop();
  });

  it("shows the saved chat list before each chat's messages are read, and asks the server after both", async () => {
    const m = await ready();
    m.receive(msg('c1', 'omar@dm.sa', 3));
    await jest.advanceTimersByTimeAsync(3000);
    await flush();
    m.stop();

    // Each chat's saved messages (its manifest and chunks) are slow to read this time.
    // (The storage mock's multiGet is a jest.fn that getItem also uses: wrap its own code.)
    let release!: () => void;
    const held = new Promise<void>(resolve => (release = resolve));
    const multiGet = AsyncStorage.multiGet as unknown as jest.Mock<(...args: any[]) => any>;
    const real = multiGet.getMockImplementation()!;
    multiGet.mockImplementation(async (keys: readonly string[], ...rest: any[]) => {
      if (keys.some(k => String(k).startsWith(P + 'thread.'))) await held;
      return real(keys, ...rest);
    });
    try {
      await slowStart(release);
    } finally {
      multiGet.mockImplementation(real);
    }
  });

  async function slowStart(release: () => void) {
    mockRelay.mockReset();
    mockRelay.mockRejectedValue(offline());
    const again = createMessenger(ME, () => {});
    const starting = again.start();
    await flush();
    // The list is there (names, last messages) with nothing asked of the server yet.
    expect(again.state.ready).toBe(true);
    expect(again.state.cached).toBe(true);
    expect(again.state.savedChecked).toBe(true);
    expect([...again.convs.keys()].sort()).toEqual(['c1', 'c2']);
    expect(again.threads.get('c1')?.loaded).toBeFalsy();
    expect(mockRelay).not.toHaveBeenCalled();

    // A notification's message arrives meanwhile (and one older than what the phone saved).
    again.seed(msg('c1', 'omar@dm.sa', 4) as any);
    again.seed(msg('c1', 'omar@dm.sa', 0) as any);
    setItem.mockClear();
    await jest.advanceTimersByTimeAsync(3000);
    await flush();
    // Nothing is saved while the messages are still being read.
    expect(written()).toEqual([]);

    release();
    await starting;
    await flush();
    const c1 = again.threads.get('c1')!;
    expect(c1.loaded).toBe(true);
    expect(c1.list.map(x => x.id)).toEqual(['c1-m1', 'c1-m2', 'c1-m3', 'c1-m4']);
    expect(c1.list.at(-1)!.seeded).toBe(true);
    expect(again.threads.get('c2')!.list.map(x => x.id)).toEqual(['c2-m1']);
    // Only now the server is asked.
    expect(mockRelay.mock.calls.filter(([op]) => op === 'bootstrap')).toHaveLength(1);
    // Settings › Storage: what the saved chats take, from the sizes already known.
    const usage = await again.savedUsage();
    expect(usage.chats).toBe(2);
    expect(usage.bytes).toBeGreaterThan(0);
    again.stop();
  }

  it('with nothing saved, says so at once (placeholder rows) and waits for the server', async () => {
    mockRelay.mockReset();
    mockRelay.mockRejectedValue(offline());
    const m = createMessenger(ME, () => {});
    expect(m.state.savedChecked).toBe(false);
    await m.start();
    await flush();
    expect(m.state.savedChecked).toBe(true);
    expect(m.state.ready).toBe(false);
    expect(m.state.cached).toBe(false);
    m.stop();
  });
});

describe('when the live stream keeps failing', () => {
  it('catches up less and less often (5 s up to 60 s), and not in the background', async () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.999);
    streamWorks = false;
    const m = createMessenger(ME, () => {});
    await m.start();
    await flush();
    const times: number[] = [];
    mockRelay.mockClear();
    const base = mockRelay.getMockImplementation()!;
    mockRelay.mockImplementation(async (op, data) => {
      if (op === 'conversations.list') times.push(Date.now());
      return base(op, data);
    });
    for (let s = 0; s < 600; s++) {
      await jest.advanceTimersByTimeAsync(1000);
    }
    const gaps = times.slice(1).map((t, i) => Math.round((t - times[i]) / 1000));
    expect(times.length).toBeLessThan(20); // every 5 s would be 100+
    expect(gaps.slice(0, 4)).toEqual([10, 20, 40, 60]);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(60);
    // Reconnect attempts back off the same way.
    expect(calls('stream.ticket')).toBeLessThan(20);

    // In the background: nothing.
    appStateChange('background');
    mockRelay.mockClear();
    for (let s = 0; s < 300; s++) await jest.advanceTimersByTimeAsync(1000);
    expect(calls('conversations.list')).toBe(0);
    expect(calls('stream.ticket')).toBe(0);

    // Back in the app: a reconnect at once, and catch-ups start again at 5 s.
    appStateChange('active');
    await flush();
    expect(calls('stream.ticket')).toBe(1);
    m.stop();
  });

  it('starts over at once when the network changes', async () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.999);
    streamWorks = false;
    const m = createMessenger(ME, () => {});
    netChange({isConnected: true, isInternetReachable: true, type: 'wifi'});
    await m.start();
    await flush();
    for (let s = 0; s < 300; s++) await jest.advanceTimersByTimeAsync(1000);
    mockRelay.mockClear();
    streamWorks = true;
    netChange({isConnected: true, isInternetReachable: true, type: 'cellular'});
    await flush();
    expect(calls('stream.ticket')).toBe(1);
    expect(calls('conversations.list')).toBe(1);
    m.stop();
  });
});

describe('a stream that looks open but went silent', () => {
  it('stays while heartbeats come, and is replaced ~45 s after they stop', async () => {
    const m = await ready();
    const first = mockStreams.at(-1)!;
    for (let s = 0; s < 120; s += 20) {
      first.beat();
      await jest.advanceTimersByTimeAsync(20_000);
    }
    expect(mockStreams.at(-1)).toBe(first);
    expect(m.state.connection).toBe('online');

    mockRelay.mockClear();
    await jest.advanceTimersByTimeAsync(56_000); // no heartbeat
    expect(first.closed).toBe(true);
    expect(calls('conversations.list')).toBeGreaterThanOrEqual(1); // caught up at once
    // Unsure until the new stream answers.
    await jest.advanceTimersByTimeAsync(1_500);
    expect(mockStreams.at(-1)).not.toBe(first);
    expect(m.state.connection).toBe('connecting');
    mockStreams.at(-1)!.emit('ready');
    expect(m.state.connection).toBe('online');
    m.stop();
  });

  it('Wi-Fi to mobile data: a new stream and a catch-up at once, "Connecting…" meanwhile', async () => {
    const m = await ready();
    const first = mockStreams.at(-1)!;
    netChange({isConnected: true, isInternetReachable: true, type: 'wifi'}); // as at start
    await flush();
    mockRelay.mockClear();
    netChange({isConnected: true, isInternetReachable: null, type: 'wifi'}); // same network
    await flush();
    expect(calls('stream.ticket')).toBe(0);
    const opened = mockStreams.length;
    netChange({isConnected: true, isInternetReachable: true, type: 'cellular'});
    expect(m.state.connection).toBe('connecting');
    await flush();
    expect(first.closed).toBe(true);
    // The ticket from a moment ago still works: the new stream opens without asking again.
    expect(mockStreams.length).toBe(opened + 1);
    expect(calls('stream.ticket')).toBe(0);
    expect(calls('conversations.list')).toBeGreaterThanOrEqual(1);
    mockStreams.at(-1)!.emit('ready');
    expect(m.state.connection).toBe('online');
    m.stop();
  });
});

describe('coming back to the app', () => {
  it('opens the stream at once with a ticket kept from before, and catches up meanwhile', async () => {
    const m = await ready();
    appStateChange('background');
    await flush();
    await jest.advanceTimersByTimeAsync(60_000); // a minute in another app
    mockRelay.mockClear();
    const opened = mockStreams.length;
    appStateChange('active');
    await flush();
    expect(calls('stream.ticket')).toBe(0);
    expect(mockStreams.length).toBe(opened + 1);
    // New messages are asked for before the stream has even answered.
    expect(calls('conversations.list')).toBe(1);
    mockStreams.at(-1)!.emit('ready');
    await flush();
    expect(m.state.connection).toBe('online');
    m.stop();
  });

  it('asks for a new ticket after a longer absence', async () => {
    const m = await ready();
    appStateChange('background');
    await flush();
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    mockRelay.mockClear();
    appStateChange('active');
    await flush();
    expect(calls('stream.ticket')).toBe(1);
    m.stop();
  });

  it('never reuses a ticket whose stream did not answer', async () => {
    const m = await ready();
    appStateChange('background');
    await flush();
    appStateChange('active');
    await flush();
    mockRelay.mockClear();
    mockStreams.at(-1)!.close(); // refused before "ready"
    await jest.advanceTimersByTimeAsync(2_000);
    expect(calls('stream.ticket')).toBe(1);
    m.stop();
  });

  it('iPhone: Control Centre or the app switcher ("inactive") keeps the stream', async () => {
    const m = await ready();
    const live = mockStreams.at(-1)!;
    appStateChange('inactive');
    await flush();
    appStateChange('active');
    await flush();
    expect(live.closed).toBe(false);
    expect(m.state.connection).toBe('online');
    m.stop();
  });
});

describe('the directory on the phone', () => {
  const saveDirectory = (age: number) =>
    AsyncStorage.multiSet([
      [P + 'directory', JSON.stringify([{user: 'huda@dm.sa', name: 'Huda'}])],
      [P + 'directoryAt', JSON.stringify(Date.now() - age)],
    ]);
  it('a copy under 12 hours old is used without asking the server', async () => {
    await saveDirectory(3_600_000);
    const m = await ready();
    expect(calls('directory')).toBe(0);
    expect(m.people.get('huda@dm.sa')?.name).toBe('Huda');
    // Pull to refresh asks anyway.
    await m.loadDirectory(true);
    expect(calls('directory')).toBe(1);
    expect(m.people.get('omar@dm.sa')?.name).toBe('Omar Khan');
    m.stop();
  });

  it('an older copy is refreshed in the background', async () => {
    await saveDirectory(13 * 3_600_000);
    const m = await ready();
    expect(calls('directory')).toBe(1);
    expect(Number(await AsyncStorage.getItem(P + 'directoryAt'))).toBeGreaterThan(Date.now() - 60_000);
    m.stop();
  });

  it('someone unknown writing asks for the directory again', async () => {
    await saveDirectory(3_600_000);
    const m = await ready();
    directory = [{user: 'new@dm.sa', employee: 'E9', name: 'New Colleague'}];
    m.receive(msg('c1', 'new@dm.sa', 5));
    await flush();
    expect(calls('directory')).toBe(1);
    expect(m.people.get('new@dm.sa')?.name).toBe('New Colleague');
    m.stop();
  });
});

describe('waits', () => {
  it('grow step by step with jitter, up to the last step', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0);
    expect(stepDelay([5, 10, 20], 0)).toBe(2.5);
    expect(stepDelay([5, 10, 20], 9)).toBe(10);
  });
});

describe('bubble widths', () => {
  it('fit inside the bubble on a small phone and grow voice notes with the font', () => {
    for (const width of [320, 360, 390, 430])
      for (const fontScale of [1, 1.5, 2]) {
        const s = bubbleSizes(width, fontScale);
        const inside = (width - 20) * 0.82 - 18;
        expect(s.media).toBeLessThanOrEqual(inside);
        expect(s.voice).toBeLessThanOrEqual(inside);
        expect(s.media).toBeGreaterThanOrEqual(Math.min(200, Math.floor(inside)));
      }
    expect(bubbleSizes(390, 1)).toEqual({max: 285, media: 242, voice: 260});
    expect(bubbleSizes(430, 2).voice).toBeGreaterThan(bubbleSizes(430, 1).voice);
  });
});
