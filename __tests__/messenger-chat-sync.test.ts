import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {AppState} from 'react-native';

// Reading, catching up and opening chats: read receipts and typing per chat, archived chats,
// the open chat catching up after the connection was down, and chats the phone doesn't have.
const mockRelay = jest.fn<(op: string, data?: any) => Promise<any>>();
jest.mock('../src/messenger/api', () => ({
  relay: (op: string, data?: any) => mockRelay(op, data),
  uploadFile: jest.fn(),
  cancelRemoteUpload: jest.fn(),
  withStatus: (message: string, status: number) =>
    Object.assign(new Error(message), {status}),
}));
import {createMessenger, totalUnread} from '../src/messenger/store';
import {loadSeq} from '../src/messenger/outbox';

const ME = 'sara@dm.sa';
const OMAR = 'omar@dm.sa';
const MONA = 'mona@dm.sa';
const conv = (id: string, extra: object = {}) => ({
  id,
  kind: 'direct',
  title: '',
  peer: OMAR,
  role: 'member',
  pinned: false,
  archived: false,
  unread: 0,
  memberCount: 2,
  createdAt: '2026-11-01T00:00:00.000Z',
  ...extra,
});
const at = (minute: number) =>
  new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();
const msg = (id: string, minute: number, extra: object = {}) => ({
  id,
  conversationId: 'c1',
  sender: OMAR,
  kind: 'text',
  body: id,
  createdAt: at(minute),
  reactions: [] as any[],
  ...extra,
});
const offline = () =>
  Object.assign(new Error('No connection. Check your network.'), {status: 0});

// The server's copy of chat c1, three messages a page (the panel's messages.list). Ids sort
// below "ffff…" and above "0000…", as the panel's uuids do.
const PAGE = 3;
let history: any[] = [];
let history2: any[] = []; // chat c2
let chats: any[] = [];
// The panel's newest change number (bootstrap, conversations.list); undefined: an older panel.
let seqNow: number | undefined;
// The panel's changes.since; null: not there (an older ERP relay refuses it).
let feed: ((after: number) => any) | null = null;
const after = (m: any, c: {at: string; id: string}) =>
  m.createdAt > c.at || (m.createdAt === c.at && m.id > c.id);
function list(data: any) {
  const all = data.conversationId === 'c2' ? history2 : history;
  if (data.after) {
    const i = all.findIndex(m => after(m, data.after));
    const rows = i < 0 ? [] : all.slice(i, i + PAGE);
    return {messages: rows, more: true, newer: i >= 0 && i + PAGE < all.length};
  }
  if (data.before) {
    const end = all.findIndex(m => !after(data.before, m) || m.id === data.before.id);
    const e = end < 0 ? all.length : end;
    return {messages: all.slice(Math.max(0, e - PAGE), e), more: e - PAGE > 0, newer: false};
  }
  return {messages: all.slice(-PAGE), more: all.length > PAGE, newer: false};
}
function server() {
  mockRelay.mockImplementation(async (op, data) => {
    switch (op) {
      case 'bootstrap':
        return {me: {user: ME, name: 'Sara'}, limits: {}, conversations: chats, calls: [], seq: seqNow};
      case 'conversations.list':
        return {conversations: chats, seq: seqNow};
      case 'conversations.get': {
        const c = chats.find(x => x.id === data.conversationId);
        if (!c) throw Object.assign(new Error('Not found.'), {status: 404});
        return {conversation: c};
      }
      case 'changes.since':
        if (!feed) throw Object.assign(new Error('Not available.'), {status: 403});
        return feed(data.after);
      case 'messages.list':
        return list(data);
      case 'messages.read':
      case 'typing':
        return {ok: true};
      case 'messages.pins':
        return {pins: []};
      default:
        throw offline();
    }
  });
}
const flush = async () => {
  for (let i = 0; i < 200; i++) await Promise.resolve();
};
async function open() {
  const m = createMessenger(ME, () => {});
  await m.start();
  await flush();
  return m;
}
const calls = (op: string) =>
  mockRelay.mock.calls.filter(([name]) => name === op).map(([, data]) => data);
const originalState = AppState.currentState;

beforeEach(async () => {
  jest.useFakeTimers({doNotFake: ['nextTick', 'setImmediate']});
  Object.defineProperty(AppState, 'currentState', {value: 'active', configurable: true});
  await AsyncStorage.clear();
  history = [1, 2, 3, 4, 5, 6, 7].map(n => msg(`a${n}`, n));
  history2 = [1, 2].map(n => msg(`b${n}`, n, {conversationId: 'c2', sender: MONA}));
  seqNow = undefined;
  feed = null;
  chats = [conv('c1'), conv('c2', {peer: 'mona@dm.sa'})];
  mockRelay.mockReset();
  server();
});
afterEach(() => {
  jest.useRealTimers();
  Object.defineProperty(AppState, 'currentState', {value: originalState, configurable: true});
});

describe('reading chats one after another', () => {
  it('sends a read receipt for every chat, not only the last', async () => {
    const m = await open();
    m.markRead('c1');
    m.markRead('c2');
    await jest.advanceTimersByTimeAsync(500);
    expect(calls('messages.read').map(d => d.conversationId).sort()).toEqual(['c1', 'c2']);
    m.stop();
  });

  it('signals typing in each chat on its own', async () => {
    const m = await open();
    m.sendTyping('c1');
    m.sendTyping('c2');
    m.sendTyping('c1'); // within 3 seconds: not again
    expect(calls('typing').map(d => d.conversationId)).toEqual(['c1', 'c2']);
    m.stop();
  });

  it('a chat closed after another one opened on top leaves that one open', async () => {
    const m = await open();
    m.setActive('c1');
    m.setNearBottom(false);
    m.setActive('c2');
    expect(m.state.nearBottom).toBe(true); // c1's scroll doesn't carry over
    m.leave('c1');
    expect(m.state.active).toBe('c2');
    m.leave('c2');
    expect(m.state.active).toBeNull();
    m.stop();
  });
});

describe('archived chats', () => {
  it('stay archived when a message comes, and stay out of the app badge', async () => {
    chats = [conv('c1', {archived: true})];
    const m = await open();
    m.receive(msg('new', 30) as never);
    expect(m.convs.get('c1')).toMatchObject({archived: true, unread: 1});
    expect(totalUnread(m)).toBe(0);
    m.stop();
  });
});

describe('opening a chat', () => {
  it("asks the server for a chat the phone doesn't have, and says when it isn't there", async () => {
    const m = await open();
    mockRelay.mockImplementation(async (op, data) => {
      if (op !== 'conversations.get') throw offline();
      if (data.conversationId === 'c9') return {conversation: conv('c9')};
      if (data.conversationId === 'gone')
        throw Object.assign(new Error('Not found.'), {status: 404});
      throw offline();
    });
    expect(await m.fetchConversation('c9')).toBe('ok');
    expect(m.convs.has('c9')).toBe(true);
    expect(await m.fetchConversation('gone')).toBe('gone');
    expect(await m.fetchConversation('later')).toBe('offline');
    m.stop();
  });

  it('loads from the first unread message when the latest page does not reach it, then a page before', async () => {
    const m = await open();
    await m.loadUnread('c1', at(2));
    const lists = calls('messages.list');
    expect(lists[0].after).toEqual({at: at(2), id: 'ffffffff-ffff-ffff-ffff-ffffffffffff'});
    expect(lists[1].before).toMatchObject({id: 'a3'});
    expect(m.thread('c1').list.map(x => x.id)).toEqual(['a1', 'a2', 'a3', 'a4', 'a5']);
    expect(m.thread('c1').newer).toBe(true);
    m.stop();
  });

  it('goes to a date: asks from just before midnight, then for the page before it', async () => {
    const m = await open();
    await m.loadMessages('c1'); // a5 a6 a7
    mockRelay.mockClear();
    const hit = await m.loadDay('c1', Date.parse(at(3)));
    expect(hit).toMatchObject({id: 'a3'}); // sent at that very moment: included
    const lists = calls('messages.list');
    expect(lists[0].after.at).toBe(new Date(Date.parse(at(3)) - 1).toISOString());
    expect(lists[1].before).toMatchObject({id: 'a3'});
    expect(m.thread('c1').list.map(x => x.id)).toEqual(['a1', 'a2', 'a3', 'a4', 'a5']);
    expect(m.thread('c1').newer).toBe(true);
    m.stop();
  });

  it('goes to a loaded date without the panel, and not from the first message loaded', async () => {
    const m = await open();
    await m.loadMessages('c1'); // a5 a6 a7
    mockRelay.mockClear();
    mockRelay.mockImplementation(async () => {
      throw offline();
    });
    expect(await m.loadDay('c1', Date.parse(at(6)))).toMatchObject({id: 'a6'});
    expect(await m.loadDay('c1', Date.parse(at(8)))).toBe('none');
    expect(calls('messages.list')).toEqual([]);
    // a5 is the first one loaded: earlier ones of that day may exist, and the panel is away.
    expect(await m.loadDay('c1', Date.parse(at(5)))).toBeNull();
    expect(m.thread('c1').list.map(x => x.id)).toEqual(['a5', 'a6', 'a7']);
    m.stop();
  });

  it('keeps the chat as it is when nothing was sent since that date', async () => {
    const m = await open();
    await m.loadMessages('c1');
    m.thread('c1').stale = true; // the phone's copy may miss newer ones: the panel is asked
    expect(await m.loadDay('c1', Date.parse(at(30)))).toBe('none');
    expect(m.thread('c1').list.map(x => x.id)).toEqual(['a5', 'a6', 'a7']);
    m.stop();
  });

  it('remembers where I read up to, for the next "unread" line', async () => {
    chats = [conv('c1', {last: {id: 'a7', sender: OMAR, kind: 'text', at: at(7)}, unread: 2})];
    const m = await open();
    m.markRead('c1');
    expect(m.convs.get('c1')!.readAt).toBe(at(7));
    m.stop();
  });
});

describe('catching up after the connection was down', () => {
  it('shows edits, reactions and deletions in the open chat, keeping older pages and unsent messages', async () => {
    const m = await open();
    m.setActive('c1');
    await m.loadMessages('c1');
    await m.loadMessages('c1', 'older');
    expect(m.thread('c1').list.map(x => x.id)).toEqual(['a2', 'a3', 'a4', 'a5', 'a6', 'a7']);
    await m.send('c1', 'not sent yet'); // the server can't take it now
    await flush();

    // Meanwhile: h6 edited, h3 deleted for everyone, h5 deleted for me, a reaction on h4.
    history = history
      .filter(x => x.id !== 'a5')
      .map(x =>
        x.id === 'a6'
          ? {...x, body: 'edited', editedAt: at(40)}
          : x.id === 'a3'
          ? {...x, deleted: true, body: ''}
          : x.id === 'a4'
          ? {...x, reactions: [{user: OMAR, emoji: '👍'}]}
          : x,
      );
    await m.resync();
    await flush();
    const now = m.thread('c1').list;
    expect(now.map(x => x.id).slice(0, 5)).toEqual(['a2', 'a3', 'a4', 'a6', 'a7']);
    expect(now.find(x => x.id === 'a6')!.body).toBe('edited');
    expect(now.find(x => x.id === 'a3')!.deleted).toBe(true);
    expect(now.find(x => x.id === 'a4')!.reactions).toHaveLength(1);
    expect(now[now.length - 1]).toMatchObject({body: 'not sent yet', pending: true});
    m.stop();
  });

  it('while reading further up, more than a page of new messages waits behind "jump to latest"', async () => {
    const m = await open();
    m.setActive('c1');
    await m.loadMessages('c1');
    m.setNearBottom(false);
    history = [...history, ...[8, 9, 10, 11].map(n => msg(`a${n}`, n))];
    await m.resync();
    await flush();
    expect(m.thread('c1').list.map(x => x.id)).toEqual(['a5', 'a6', 'a7']);
    expect(m.thread('c1').newer).toBe(true);
    m.stop();
  });
});

describe("exact catch-up from the panel's change numbers", () => {
  const page = (changes: any[], last: number, more = false) => ({changes, last, more, reset: false});
  const edited = () => ({...history2[0], body: 'edited', editedAt: at(40)});
  const reacted = () => ({...history2[1], reactions: [{user: OMAR, emoji: '👍'}]});
  async function openAt(seq: number) {
    seqNow = seq;
    const m = await open();
    await m.loadMessages('c2');
    m.setActive('c1');
    await m.loadMessages('c1');
    mockRelay.mockClear();
    return m;
  }

  it('catch-up applies changes in chats that are not open', async () => {
    const m = await openAt(10);
    feed = after =>
      after === 10
        ? page([{type: 'message', message: edited(), seq: 11}, {type: 'message', message: reacted(), seq: 12}], 12)
        : page([], after);
    expect(await m.resync()).toBe(true);
    await flush();
    expect(calls('conversations.list')).toHaveLength(0);
    expect(calls('changes.since')).toEqual([{after: 10}]);
    const c2 = m.thread('c2');
    expect(c2.stale).toBeFalsy();
    expect(c2.list.find(x => x.id === 'b1')).toMatchObject({body: 'edited', editedAt: at(40)});
    expect(c2.list.find(x => x.id === 'b2')!.reactions).toHaveLength(1);
    // And the chat as saved on the phone shows them too.
    await jest.advanceTimersByTimeAsync(3_000);
    const manifest = JSON.parse((await AsyncStorage.getItem(`messenger.${ME}.thread.c2`)) || '{}');
    const newest = manifest.chunks[manifest.chunks.length - 1].id;
    const saved = JSON.parse(
      (await AsyncStorage.getItem(`messenger.${ME}.thread.c2.${newest}`)) || '[]',
    );
    expect(saved.find((x: any) => x.id === 'b1').body).toBe('edited');
    expect(saved.find((x: any) => x.id === 'b2').reactions).toHaveLength(1);
    m.stop();
  });

  it('pages until more is false', async () => {
    const m = await openAt(10);
    feed = after =>
      after === 10
        ? page([{type: 'message', message: edited(), seq: 11}], 11, true)
        : after === 11
        ? page([{type: 'message', message: reacted(), seq: 12}], 12)
        : page([], after);
    await m.resync();
    await flush();
    expect(calls('changes.since')).toEqual([{after: 10}, {after: 11}]);
    expect(m.thread('c2').list.find(x => x.id === 'b2')!.reactions).toHaveLength(1);
    m.stop();
  });

  it('lastSeq advances and is saved', async () => {
    const m = await openAt(10);
    expect(m.lastSeq()).toBe(10);
    // Numbers of changes the phone can't see still count (the page's last).
    feed = after => (after === 10 ? page([{type: 'message', message: edited(), seq: 11}], 15) : page([], after));
    await m.resync();
    await flush();
    expect(m.lastSeq()).toBe(15);
    await jest.advanceTimersByTimeAsync(3_000);
    expect(await loadSeq(ME)).toBe(15);
    // The next catch-up starts there.
    await m.resync();
    expect(calls('changes.since').map(d => d.after)).toEqual([10, 15]);
    // Never backwards.
    m.noteSeq(12);
    expect(m.lastSeq()).toBe(15);
    m.stop();
    // A new start on this phone remembers it.
    const again = createMessenger(ME, () => {});
    seqNow = undefined; // the panel isn't reached: the saved chats show
    mockRelay.mockImplementation(async () => {
      throw offline();
    });
    await again.start();
    await flush();
    expect(again.lastSeq()).toBe(15);
    again.stop();
  });

  it('reset falls back to the full catch-up', async () => {
    // The phone holds a number past the panel's newest (a database restore): reset, and the
    // full catch-up's number replaces it, lower or not.
    const m = await openAt(60);
    seqNow = 50;
    feed = after => ({changes: [], last: after, more: false, reset: true});
    expect(await m.resync()).toBe(true);
    await flush();
    expect(calls('changes.since')).toEqual([{after: 60}]);
    expect(calls('conversations.list')).toHaveLength(1);
    expect(m.lastSeq()).toBe(50);
    expect(m.thread('c2').stale).toBe(true); // reloads when opened, as before
    m.stop();
  });

  it('an older panel (changes.since fails) falls back too', async () => {
    const m = await openAt(10);
    feed = null; // refused: 403 "Not available."
    expect(await m.resync()).toBe(true);
    await flush();
    expect(calls('changes.since')).toHaveLength(1);
    expect(calls('conversations.list')).toHaveLength(1);
    // Not asked again on every catch-up.
    await m.resync();
    expect(calls('changes.since')).toHaveLength(1);
    expect(calls('conversations.list')).toHaveLength(2);
    m.stop();
  });

  it('a conversation change reloads the messages of a chat the phone holds, once per catch-up', async () => {
    const m = await openAt(10);
    history2 = [...history2, msg('b3', 3, {conversationId: 'c2', sender: MONA})];
    feed = after =>
      after === 10
        ? page(
            [
              {type: 'conversation', conversationId: 'c2', seq: 11},
              {type: 'conversation', conversationId: 'c2', seq: 12},
              {type: 'conversation', conversationId: 'c9', seq: 13}, // not on this phone
            ],
            13,
          )
        : page([], after);
    chats = [...chats, conv('c9')];
    await m.resync();
    await flush();
    expect(calls('conversations.get').map(d => d.conversationId).sort()).toEqual(['c2', 'c9']);
    expect(calls('messages.list').map(d => d.conversationId)).toEqual(['c2']);
    expect(m.thread('c2').list.map(x => x.id)).toEqual(['b1', 'b2', 'b3']);
    expect(m.convs.has('c9')).toBe(true);
    expect(m.lastSeq()).toBe(13);
    m.stop();
  });

  it('keeps a translation the phone has when the delivered message has none', async () => {
    const m = await openAt(10);
    const translation = {lang: 'en' as const, body: 'hello'};
    m.receive({...history2[1], translation} as never);
    feed = after => (after === 10 ? page([{type: 'message', message: {...reacted(), translation: null}, seq: 11}], 11) : page([], after));
    await m.resync();
    await flush();
    expect(m.thread('c2').list.find(x => x.id === 'b2')).toMatchObject({translation});
    expect(m.thread('c2').list.find(x => x.id === 'b2')!.reactions).toHaveLength(1);
    m.stop();
  });

  it('a chat that came back gone is not reloaded; a full catch-up takes it off the list', async () => {
    const m = await openAt(10);
    chats = chats.filter(c => c.id !== 'c2'); // deleted on the panel
    feed = after =>
      after === 10 ? page([{type: 'conversation', conversationId: 'c2', seq: 11}], 11) : page([], after);
    expect(await m.resync()).toBe(true);
    await flush();
    await m.resync(); // joins or follows the full one it queued
    await flush();
    expect(calls('messages.list').filter(d => d.conversationId === 'c2')).toHaveLength(0);
    expect(calls('conversations.list')).toHaveLength(1);
    expect(m.convs.has('c2')).toBe(false);
    expect(m.lastSeq()).toBe(11); // no reset
    m.stop();
  });

  it("a reload that fails leaves the chat stale and the number moves on", async () => {
    const m = await openAt(10);
    feed = after =>
      after === 10 ? page([{type: 'conversation', conversationId: 'c2', seq: 11}], 11) : page([], after);
    const base = mockRelay.getMockImplementation()!;
    mockRelay.mockImplementation(async (op, data) => {
      if (op === 'messages.list' && data.conversationId === 'c2') throw offline();
      return base(op, data);
    });
    expect(await m.resync()).toBe(true);
    await flush();
    expect(m.thread('c2').stale).toBe(true); // loads again when opened
    expect(m.lastSeq()).toBe(11);
    m.stop();
  });

  it('a chat that keeps failing holds the catch-up three times at most', async () => {
    const m = await openAt(10);
    feed = after =>
      after === 10 ? page([{type: 'conversation', conversationId: 'c2', seq: 11}], 11) : page([], after);
    const base = mockRelay.getMockImplementation()!;
    mockRelay.mockImplementation(async (op, data) => {
      if (op === 'conversations.get' && data.conversationId === 'c2') throw offline();
      return base(op, data);
    });
    expect(await m.resync()).toBe(false);
    expect(await m.resync()).toBe(false);
    expect(m.lastSeq()).toBe(10);
    expect(await m.resync()).toBe(true);
    expect(m.lastSeq()).toBe(11);
    expect(m.thread('c2').stale).toBe(true);
    m.stop();
  });

  it('a relay that refused changes.since is asked again after 30 minutes', async () => {
    const m = await openAt(10);
    feed = null;
    await m.resync();
    feed = after => page([], after);
    await jest.advanceTimersByTimeAsync(29 * 60_000);
    await m.resync();
    expect(calls('changes.since')).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(2 * 60_000);
    await m.resync();
    expect(calls('changes.since').length).toBeGreaterThan(1);
    m.stop();
  });
});
