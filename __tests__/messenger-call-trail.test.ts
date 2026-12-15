import {describe, expect, it, jest} from '@jest/globals';

// This phone's side of each call goes to the panel, next to the server's trail, so a call that
// dropped can be explained (Arshad, 2026-12-15: the phone's own log died with a reinstall).

jest.mock('react-native', () => ({Platform: {OS: 'android'}}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => {}),
}));
jest.mock('../src/messenger/errorLog', () => ({errorReportUrl: () => null, errorDevice: async () => 'dev'}));

import {createCallTrail, trailUrl} from '../src/messenger/callTrail';

const CALL = 'bedb5771-4afa-4b0c-b128-e988b333d925';
const REPORT = 'https://panel.example/api/messenger/v1/app-errors?t=abc';

function make(opts: {url?: string | null; status?: number; fail?: boolean; saved?: string | null} = {}) {
  const posts: {url: string; body: any}[] = [];
  let stored: string | null = opts.saved ?? null;
  const timers: (() => void)[] = [];
  const t = createCallTrail({
    url: () => (opts.url === undefined ? REPORT : opts.url),
    device: async () => 'phone-1',
    post: async (url, body) => {
      if (opts.fail) throw new Error('offline');
      posts.push({url, body: JSON.parse(body)});
      return {ok: (opts.status ?? 200) < 300, status: opts.status ?? 200};
    },
    load: async () => stored,
    save: async v => {
      stored = v;
    },
    now: () => Date.parse('2026-12-15T12:29:53Z'),
    schedule: run => void timers.push(run),
  });
  return {t, posts, timers, stored: () => stored};
}

describe('call trail', () => {
  it('reports to the error link, one path over', () => {
    expect(trailUrl(REPORT)).toBe('https://panel.example/api/messenger/v1/call-trail?t=abc');
    expect(trailUrl(null)).toBeNull();
    expect(trailUrl('https://elsewhere/x')).toBeNull();
  });

  it('batches steps and sends them once', async () => {
    const {t, posts, timers} = make();
    t.add(CALL, 'join', 'answer');
    t.add(CALL, 'active');
    expect(timers).toHaveLength(1); // one flush scheduled for both
    timers[0]();
    await t.flush();
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toContain('/call-trail?t=abc');
    expect(posts[0].body.device).toBe('phone-1');
    expect(posts[0].body.events.map((e: any) => e.event)).toEqual(['join', 'active']);
    expect(t.queued()).toBe(0);
  });

  it('ignores steps without a real call id', () => {
    const {t} = make();
    t.add(null, 'join');
    t.add('not-a-call', 'join');
    expect(t.queued()).toBe(0);
  });

  it('keeps the steps when offline, and sends them with the ones saved before a restart', async () => {
    const offline = make({fail: true});
    offline.t.add(CALL, 'hangup', 'button');
    await offline.t.flush();
    expect(offline.t.queued()).toBe(1);
    // The app restarts: a new trail on the same storage.
    const next = make({saved: offline.stored()});
    next.t.add(CALL, 'released');
    await next.t.flush();
    expect(next.posts[0].body.events.map((e: any) => e.event)).toEqual(['hangup', 'released']);
  });

  it('waits for a link before sending', async () => {
    const {t, posts} = make({url: null});
    t.add(CALL, 'join');
    await t.flush();
    expect(posts).toHaveLength(0);
    expect(t.queued()).toBe(1);
  });
});
