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

const ME = 'sara@dm.sa';
const OMAR = 'omar@dm.sa';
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
let chats: any[] = [];
const after = (m: any, c: {at: string; id: string}) =>
  m.createdAt > c.at || (m.createdAt === c.at && m.id > c.id);
function list(data: any) {
  const all = history;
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
        return {me: {user: ME, name: 'Sara'}, limits: {}, conversations: chats, calls: []};
      case 'conversations.list':
        return {conversations: chats};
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
