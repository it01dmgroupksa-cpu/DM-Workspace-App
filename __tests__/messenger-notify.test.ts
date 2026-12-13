import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import {AppState} from 'react-native';

const mockRelay = jest.fn<(op: string, data?: any) => Promise<any>>();
jest.mock('../src/messenger/api', () => ({
  relay: (op: string, data?: any) => mockRelay(op, data),
  uploadFile: jest.fn(),
  cancelRemoteUpload: jest.fn(),
  withStatus: (message: string, status: number) =>
    Object.assign(new Error(message), {status}),
}));
import {chatOf, messageOf, seedInbox, seedPush, seedTray, settleInbox} from '../src/messenger/notify';
import {createMessenger} from '../src/messenger/store';

// Which chat a notification in the tray belongs to, whatever shape Android hands it back in.
const shown = (data: any) => ({request: {identifier: 'x', content: {data}}}) as any;

describe('the chat of a notification in the tray', () => {
  it("reads the push's data as sent", () => {
    expect(chatOf(shown({type: 'message', conversationId: 'c1', messageId: 'm1'}))).toBe('c1');
  });

  it("reads Android's raw extras, where the push's data is a JSON string under body", () => {
    const body = JSON.stringify({type: 'message', conversationId: 'c2'});
    expect(chatOf(shown({body, 'android.title': 'Omar'}))).toBe('c2');
  });

  it('reads the app\'s own Android chat notifications', () => {
    expect(chatOf(shown({type: 'message', conversationId: 'c3', 'android.messages': null}))).toBe('c3');
  });

  it('leaves everything else alone: calls, "reply not sent", other apps\' text', () => {
    expect(chatOf(shown({type: 'call', conversationId: 'c1', callId: 'k'}))).toBeNull();
    expect(chatOf(shown({type: 'reply-notice', conversationId: 'c1'}))).toBeNull();
    expect(chatOf(shown({body: 'not json'}))).toBeNull();
    expect(chatOf(shown(null))).toBeNull();
  });
});

const ME = 'sara@dm.sa';
const OMAR = 'omar@dm.sa';
const conv = (id: string) => ({
  id, kind: 'direct', title: '', peer: OMAR, role: 'member', pinned: false, archived: false,
  unread: 0, memberCount: 2, createdAt: '2026-11-01T00:00:00.000Z',
});
const pushed = (id: string, extra: object = {}) => ({
  id, conversationId: 'c1', sender: OMAR, kind: 'text', body: `hello ${id}`,
  createdAt: '2026-12-01T09:10:00.000Z', ...extra,
});
const flush = async () => {
  for (let i = 0; i < 200; i++) await Promise.resolve();
};
const originalState = AppState.currentState;

describe('seeding a notification\'s message into its chat', () => {
  beforeEach(async () => {
    jest.useFakeTimers({doNotFake: ['nextTick', 'setImmediate']});
    Object.defineProperty(AppState, 'currentState', {value: 'active', configurable: true});
    await AsyncStorage.clear();
    mockRelay.mockReset();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    Object.defineProperty(AppState, 'currentState', {value: originalState, configurable: true});
  });

  // A started messenger with chat c1, then the relay never answers (offline, or slow).
  async function started(stay = false) {
    mockRelay.mockImplementation(async op => {
      if (op === 'bootstrap')
        return {me: {user: ME, name: 'Sara'}, limits: {}, conversations: [conv('c1')], calls: []};
      if (op === 'messages.list' && stay) return new Promise(() => {});
      throw Object.assign(new Error('No connection.'), {status: 0});
    });
    const m = createMessenger(ME, () => {});
    await m.start();
    await flush();
    return m;
  }

  it('a tap with m shows the message in the opened chat while the relay never answers', async () => {
    const m = await started(true);
    seedPush(m.seed, {type: 'message', conversationId: 'c1', m: pushed('p1')});
    void m.loadMessages('c1');
    expect(m.thread('c1').list.map(x => x.id)).toEqual(['p1']);
    expect(m.thread('c1').list[0]).toMatchObject({body: 'hello p1', reactions: [], seeded: true});
    expect(m.convs.get('c1')?.last).toMatchObject({id: 'p1', at: '2026-12-01T09:10:00.000Z'});
    m.stop();
  });

  it('reads m as a JSON string too', async () => {
    const m = await started();
    seedPush(m.seed, {m: JSON.stringify(pushed('p2', {reply: {id: 'r', sender: ME, body: 'q'}, mentions: [ME]}))});
    expect(m.thread('c1').list[0]).toMatchObject({id: 'p2', reply: {id: 'r', sender: ME, body: 'q'}, mentions: [ME]});
    m.stop();
  });

  it('ignores malformed m silently', () => {
    expect(messageOf({m: '{nope'})).toBeNull();
    expect(messageOf({m: pushed('x', {kind: 'image'})})).toBeNull();
    expect(messageOf({m: pushed('x', {id: undefined})})).toBeNull();
    expect(messageOf({m: pushed('x', {body: 5})})).toBeNull();
    expect(messageOf({m: pushed('x', {createdAt: 'later'})})).toBeNull();
    expect(messageOf({type: 'message'})).toBeNull();
    expect(() => seedPush(() => { throw new Error('boom'); }, {m: pushed('x')})).not.toThrow();
  });

  it('seeds the messages the phone kept from pushes, also when their notification is gone', async () => {
    const m = await started();
    const inbox = [
      JSON.stringify({type: 'message', m: pushed('k1')}),
      JSON.stringify({type: 'message', m: JSON.stringify(pushed('k2', {createdAt: '2026-12-01T09:11:00.000Z'}))}),
      '{broken',
      JSON.stringify({type: 'message'}),
    ];
    await seedInbox(m.seed, async () => inbox);
    expect(m.thread('c1').list.map(x => x.id)).toEqual(['k1', 'k2']);
    expect(m.thread('c1').list[0].seeded).toBe(true);
    // Older builds and iPhones have no inbox; a failure seeds nothing and doesn't throw.
    await expect(seedInbox(m.seed, async () => null)).resolves.toBeUndefined();
    await expect(seedInbox(m.seed, async () => { throw new Error('no such method'); })).resolves.toBeUndefined();
    m.stop();
  });

  it("lets the phone forget a kept message once the panel's own copy is in its chat", async () => {
    const inbox = [
      JSON.stringify({type: 'message', m: pushed('k1')}),
      JSON.stringify({type: 'message', m: pushed('k2')}),
      JSON.stringify({type: 'message', m: {...pushed('k3'), conversationId: 'c9'}}),
    ];
    const threads = new Map([['c1', {list: [pushed('k1'), {...pushed('k2'), seeded: true}]}]]) as any;
    const dropped: string[][] = [];
    await settleInbox(threads, async () => inbox, ids => void dropped.push(ids));
    expect(dropped).toEqual([['k1']]); // k2 is still only the push's copy; k3's chat isn't loaded
    dropped.length = 0;
    await settleInbox(new Map() as any, async () => inbox, ids => void dropped.push(ids));
    await settleInbox(threads, async () => null, ids => void dropped.push(ids));
    expect(dropped).toEqual([]);
  });

  it('seeding the same id twice changes nothing', async () => {
    const m = await started();
    m.seed(messageOf({m: pushed('p3')})!);
    const list = m.thread('c1').list;
    m.seed(messageOf({m: pushed('p3', {body: 'other'})})!);
    expect(m.thread('c1').list).toBe(list);
    m.stop();
  });

  it('seeds every message notification in the tray that has m, and survives a rejection', async () => {
    const m = await started();
    const tray = (data: any) => ({request: {identifier: 'i', content: {data}}}) as any;
    const spy = jest.spyOn(Notifications, 'getPresentedNotificationsAsync');
    spy.mockResolvedValue([
      tray({type: 'message', conversationId: 'c1', m: pushed('t1')}),
      tray({type: 'message', conversationId: 'c1'}),
      tray({type: 'call', conversationId: 'c1', m: pushed('t2')}),
      tray({body: JSON.stringify({type: 'message', conversationId: 'c1', m: pushed('t3', {createdAt: '2026-12-01T09:11:00.000Z'})})}),
    ]);
    await seedTray(m.seed);
    expect(m.thread('c1').list.map(x => x.id)).toEqual(['t1', 't3']);
    spy.mockRejectedValue(new Error('unsupported'));
    await expect(seedTray(m.seed)).resolves.toBeUndefined();
    m.stop();
  });

  it('a push without m leaves the chat as it was', async () => {
    const m = await started();
    seedPush(m.seed, {type: 'message', conversationId: 'c1', messageId: 'p9'});
    expect(m.thread('c1').list).toEqual([]);
    expect(m.convs.get('c1')?.last).toBeUndefined();
    m.stop();
  });

  it('an unknown chat is a no-op', async () => {
    const m = await started();
    m.seed(messageOf({m: pushed('u1', {conversationId: 'zz'})})!);
    expect(m.convs.has('zz')).toBe(false);
    expect(m.threads.has('zz')).toBe(false);
    m.stop();
  });

  it('never moves the change number or the unread count', async () => {
    const m = await started();
    const seq = m.lastSeq();
    m.seed(messageOf({m: pushed('p4')})!);
    expect(m.lastSeq()).toBe(seq);
    expect(m.convs.get('c1')?.unread).toBe(0);
    m.stop();
  });

  it('is not written to the chat cache', async () => {
    const m = await started();
    const base = mockRelay.getMockImplementation()!;
    mockRelay.mockImplementation(async (op, data) =>
      op === 'messages.list' ? {messages: [], more: false, newer: false} : base(op, data),
    );
    await m.loadMessages('c1');
    m.seed(messageOf({m: pushed('p5')})!);
    m.receive({...pushed('real', {createdAt: '2026-12-01T09:12:00.000Z'}), reactions: []} as never);
    await jest.advanceTimersByTimeAsync(5000);
    await flush();
    const saved = (await AsyncStorage.getAllKeys()).filter(k => /thread\.c1/.test(k));
    const text = (await Promise.all(saved.map(k => AsyncStorage.getItem(k)))).join('');
    expect(text).toContain('hello real');
    expect(text).not.toContain('hello p5');
    m.stop();
  });

  it("the panel's copy replaces the seed whole and clears the flag, and still counts as unread", async () => {
    const m = await started();
    m.seed(messageOf({m: pushed('p6')})!);
    m.receive({...pushed('p6', {body: 'hello p6 (panel)'}), reactions: [{user: ME, emoji: '+'}]} as never);
    const [one, ...rest] = m.thread('c1').list;
    expect(rest).toEqual([]);
    expect(one).toMatchObject({id: 'p6', body: 'hello p6 (panel)'});
    expect(one.seeded).toBeUndefined();
    expect(m.convs.get('c1')?.unread).toBe(1);
    m.stop();
  });

  it('counts the message once when the panel\'s chat row reaches the phone before the message', async () => {
    const m = await started();
    m.seed(messageOf({m: pushed('p7')})!);
    // The panel's row (bootstrap or conversations.list) already counts it and names it.
    (m as any).convs.set('c1', {
      ...m.convs.get('c1')!,
      unread: 1,
      last: {id: 'p7', sender: OMAR, kind: 'text', body: 'hello p7', at: '2026-12-01T09:10:00.000Z'},
    });
    m.receive({...pushed('p7'), reactions: []} as never);
    expect(m.convs.get('c1')?.unread).toBe(1);
    m.stop();
  });

  it('still counts the message when the seed went to the chat list only (older history on screen)', async () => {
    const m = await started();
    m.thread('c1').newer = true;
    m.seed(messageOf({m: pushed('p8')})!);
    expect(m.thread('c1').list).toEqual([]);
    m.receive({...pushed('p8'), reactions: []} as never);
    expect(m.convs.get('c1')?.unread).toBe(1);
    m.stop();
  });

  it('a seed made before the chats are restored shows once they are, and unknown ones are dropped', async () => {
    mockRelay.mockImplementation(async op => {
      if (op === 'bootstrap')
        return {me: {user: ME, name: 'Sara'}, limits: {}, conversations: [conv('c1')], calls: []};
      throw Object.assign(new Error('No connection.'), {status: 0});
    });
    const m = createMessenger(ME, () => {});
    m.seed(messageOf({m: pushed('early')})!);
    m.seed(messageOf({m: pushed('nowhere', {conversationId: 'zz'})})!);
    expect(m.thread('c1').list).toEqual([]);
    await m.start();
    await flush();
    expect(m.thread('c1').list.map(x => x.id)).toEqual(['early']);
    expect(m.threads.has('zz')).toBe(false);
    m.seed(messageOf({m: pushed('later', {conversationId: 'zz'})})!);
    expect(m.threads.has('zz')).toBe(false);
    m.stop();
  });

  it('the seeded mark is not written to disk, in a chat or in the chat list', async () => {
    const m = await started();
    const base = mockRelay.getMockImplementation()!;
    mockRelay.mockImplementation(async (op, data) =>
      op === 'messages.list' ? {messages: [], more: false, newer: false} : base(op, data),
    );
    await m.loadMessages('c1');
    m.seed(messageOf({m: pushed('p10')})!);
    m.receive({...pushed('real2', {createdAt: '2026-12-01T09:12:00.000Z'}), reactions: []} as never);
    await jest.advanceTimersByTimeAsync(5000);
    await flush();
    const keys = await AsyncStorage.getAllKeys();
    const text = (await Promise.all(keys.map(k => AsyncStorage.getItem(k)))).join('');
    expect(text).toContain('hello real2');
    expect(text).not.toContain('seeded');
    m.stop();
  });
});
