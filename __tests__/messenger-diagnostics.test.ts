import {describe, expect, it, jest} from '@jest/globals';

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => {}),
}));

import {
  CHATS_WINDOW_MS,
  createDiagnostics,
  createStartupClock,
  diagnosticsUrl,
  STARTUP_LIMIT_MS,
  type Startup,
} from '../src/messenger/diagnostics';
import type {CallSummary} from '../src/messenger/callStats';

const REPORT = 'https://panel.example/api/messenger/v1/app-errors?t=abc';

function setup(over: {saved?: string | null; status?: number[]; url?: string | null} = {}) {
  const posts: {url: string; body: any}[] = [];
  const statuses = [...(over.status ?? [])];
  let saved: string | null = over.saved ?? null;
  const scheduled: (() => void)[] = [];
  const d = createDiagnostics({
    url: () => (over.url === undefined ? REPORT : over.url),
    device: async () => 'device-1',
    post: async (url, body) => {
      posts.push({url, body: JSON.parse(body)});
      const status = statuses.length ? statuses.shift()! : 200;
      return {ok: status >= 200 && status < 300, status};
    },
    load: async () => saved,
    save: async value => {
      saved = value;
    },
    schedule: run => void scheduled.push(run),
    about: () => ({platform: 'android', version: '1.4', update: 'u-1', updateNumber: 7}),
  });
  return {d, posts, scheduled, saved: () => (saved ? JSON.parse(saved) : null)};
}

const startup = (i: number): Startup => ({at: new Date(i * 1000).toISOString(), readyMs: 1000 + i, chatsMs: null, chats: null});
const call = (i: number): CallSummary => ({
  callId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
  at: new Date(i * 1000).toISOString(),
  seconds: 60,
  endReason: 'ended',
  jitterMs: 4,
  lossPct: 0.5,
  rttMs: 120,
  sendKbps: 30,
  recvKbps: 32,
  relay: false,
  iceRestarts: 0,
  reconnects: 0,
  network: 'wifi',
  extra: {samples: 7},
});
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('diagnostics upload', () => {
  it('sends to the error report link, one path over', () => {
    expect(diagnosticsUrl(REPORT)).toBe('https://panel.example/api/messenger/v1/diagnostics?t=abc');
    expect(diagnosticsUrl(null)).toBeNull();
    expect(diagnosticsUrl('https://panel.example/other?t=1')).toBeNull();
  });

  it('sends start-ups and calls with what the phone is, then forgets them', async () => {
    const {d, posts, saved} = setup();
    d.addStartup(startup(1));
    d.addCall(call(1));
    await settle();
    await d.flush();
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toContain('/diagnostics?t=abc');
    expect(posts[0].body).toMatchObject({
      device: 'device-1',
      platform: 'android',
      version: '1.4',
      update: 'u-1',
      updateNumber: 7,
      startups: [startup(1)],
      calls: [call(1)],
    });
    expect(d.queued()).toBe(0);
    expect(saved()).toEqual({startups: [], calls: []});
  });

  it('keeps what was saved before the app restarted, and sends in batches of 10', async () => {
    const before = JSON.stringify({startups: [startup(0)], calls: Array.from({length: 12}, (_, i) => call(i))});
    const {d, posts, scheduled} = setup({saved: before});
    d.addCall(call(99));
    await settle();
    await d.flush();
    expect(posts[0].body.calls).toHaveLength(10);
    expect(posts[0].body.startups).toEqual([startup(0)]);
    expect(d.queued()).toBe(3);
    // The rest goes in the next batch, soon.
    expect(scheduled.length).toBeGreaterThan(0);
    await d.flush();
    expect(posts[1].body.calls.map((c: CallSummary) => c.callId)).toEqual([call(10), call(11), call(99)].map(c => c.callId));
    expect(d.queued()).toBe(0);
  });

  it('keeps at most 10 start-ups and 20 calls while offline', async () => {
    const {d} = setup({url: null});
    for (let i = 0; i < 15; i++) d.addStartup(startup(i));
    for (let i = 0; i < 25; i++) d.addCall(call(i));
    await settle();
    expect(d.queued()).toBe(30);
  });

  it('an older panel (404): drops what waits and sends nothing more', async () => {
    const {d, posts, saved} = setup({status: [404]});
    d.addStartup(startup(1));
    await settle();
    await d.flush();
    expect(d.queued()).toBe(0);
    expect(saved()).toEqual({startups: [], calls: []});
    d.addCall(call(2));
    await d.flush();
    expect(posts).toHaveLength(1);
    expect(d.queued()).toBe(0);
  });

  it('keeps the batch when the panel is down or the phone offline, drops it when refused', async () => {
    const {d, posts} = setup({status: [503, 400]});
    d.addStartup(startup(1));
    await settle();
    await d.flush();
    expect(d.queued()).toBe(1);
    await d.flush();
    expect(posts).toHaveLength(2);
    expect(d.queued()).toBe(0);
  });

  it('waits for a link (Messenger not started yet)', async () => {
    const {d, posts} = setup({url: null});
    d.addStartup(startup(1));
    await settle();
    await d.flush();
    expect(posts).toHaveLength(0);
    expect(d.queued()).toBe(1);
  });
});

describe('start-up clock', () => {
  function clock() {
    let now = 10_000;
    const reports: Startup[] = [];
    const timers: (() => void)[] = [];
    const c = createStartupClock(s => reports.push(s), {
      start: () => 10_000,
      now: () => now,
      schedule: run => void timers.push(run),
    });
    return {c, reports, timers, at: (ms: number) => (now = 10_000 + ms)};
  }

  it('measures the first screen and the chats list', () => {
    const {c, reports, at} = clock();
    at(1200);
    c.firstScreen();
    at(1900);
    c.chatsList(42);
    expect(reports).toEqual([{at: new Date(10_000).toISOString(), readyMs: 1200, chatsMs: 1900, chats: 42}]);
    // Only once per start.
    c.chatsList(43);
    c.firstScreen();
    expect(reports).toHaveLength(1);
  });

  it('reports the first screen alone when the chats list never shows', () => {
    const {c, reports, timers, at} = clock();
    at(800);
    c.firstScreen();
    expect(reports).toHaveLength(0);
    timers.forEach(run => run());
    expect(reports).toEqual([{at: new Date(10_000).toISOString(), readyMs: 800, chatsMs: null, chats: null}]);
  });

  it('does not count a chats list opened long after the start', () => {
    const {c, reports, at} = clock();
    at(1000);
    c.firstScreen();
    at(1000 + CHATS_WINDOW_MS + 1);
    c.chatsList(5);
    expect(reports[0]).toMatchObject({readyMs: 1000, chatsMs: null, chats: null});
  });

  it('skips a start nobody waited for (the app started in the background)', () => {
    const {c, reports, timers, at} = clock();
    at(STARTUP_LIMIT_MS + 1);
    c.firstScreen();
    timers.forEach(run => run());
    expect(reports).toHaveLength(0);
  });
});
