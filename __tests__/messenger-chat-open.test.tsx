import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import {ActivityIndicator, Text} from 'react-native';
import {SafeAreaProvider} from 'react-native-safe-area-context';

// Opening a chat: what the phone saved shows at once, also while the server is asked again;
// placeholder bubbles only when the phone has nothing of the chat; a spinner only above the
// messages while older ones load (or the rest of a chat that so far holds only a notification's
// message).

const ME = 'me@dm.sa';
const SARA = 'sara@dm.sa';
const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const msg = (over: any) => ({conversationId: 'd1', kind: 'text', body: '', reactions: [], ...over});
const saved = () => [
  msg({id: 'm1', sender: SARA, body: 'Saved hello', createdAt: at(20)}),
  msg({id: 'm2', sender: ME, body: 'Saved reply', createdAt: at(10)}),
];
const mockThread: any = {};
const mockConv = {id: 'd1', kind: 'direct', peer: SARA, role: 'member', memberCount: 2, unread: 0, readAt: null, createdAt: '2026-11-01T00:00:00Z'};
const mockMessenger: any = {
  me: ME,
  convs: new Map([['d1', mockConv]]),
  people: new Map([
    [SARA, {user: SARA, name: 'Sara Ali'}],
    [ME, {user: ME, name: 'Dana Me'}],
  ]),
  typing: new Map(),
  liveCalls: new Map(),
  pins: new Map(),
  progress: new Map(),
  stickers: {isFavourite: () => false},
  state: {
    ready: true,
    cached: true,
    active: 'd1',
    connection: 'connecting',
    agent: null,
    limits: {editMinutes: 15, deleteForAllHours: 48, callsEnabled: false, translation: false},
  },
  thread: () => mockThread,
  isBlocked: () => false,
  blockedCount: () => 0,
  peopleVersion: () => 1,
  draftOf: () => '',
  setDraft: jest.fn(),
  setActive: jest.fn(),
  leave: jest.fn(),
  loadMessages: jest.fn(async () => true),
  refreshPresence: jest.fn(),
  setNearBottom: jest.fn(),
  markRead: jest.fn(),
  sendTyping: jest.fn(),
};
jest.mock('../src/messenger/store', () => ({
  useMessenger: () => ({messenger: mockMessenger, version: 1}),
  useMessengerActions: () => null,
}));
jest.mock('../src/messenger/api', () => ({relay: jest.fn(async () => ({}))}));
jest.mock('../src/messenger/calls', () => ({useCalls: () => ({current: null, start: jest.fn(), join: jest.fn()})}));
jest.mock('../src/messenger/voice', () => ({useNotesOnScreen: () => ({})}));
jest.mock('../src/messenger/whatsapp', () => ({canForwardToWhatsApp: () => false, forwardToWhatsApp: jest.fn()}));
jest.mock('../src/messenger/stickers/library', () => ({receivedId: (id: string) => id}));
jest.mock('../src/messenger/components/Composer', () => ({Composer: require('react').forwardRef(() => null)}));
jest.mock('../src/messenger/components/MediaViewer', () => ({MediaViewer: () => null}));
jest.mock('../src/messenger/components/NowPlaying', () => ({NowPlaying: () => null}));
jest.mock('../src/messenger/components/ConnectionBar', () => ({ConnectionBar: () => null}));
jest.mock('../src/messenger/components/Avatar', () => ({Avatar: () => null}));
jest.mock('../src/messenger/components/VoicePlayer', () => ({VoicePlayer: () => null}));
jest.mock('../src/messenger/components/ReportModal', () => ({ReportModal: () => null}));
jest.mock('../src/messenger/components/ReactionsSheet', () => ({ReactionsSheet: () => null}));
jest.mock('../src/messenger/components/EmojiPicker', () => ({EmojiPicker: () => null}));
jest.mock('../src/messenger/components/Picker', () => ({Picker: () => null}));

import {ChatScreen} from '../src/messenger/screens/ChatScreen';

// The first draw loads the whole chat screen, slow on a busy machine.
jest.setTimeout(60_000);

const navigation: any = {
  navigate: jest.fn(),
  goBack: jest.fn(),
  canGoBack: () => true,
  addListener: jest.fn(() => () => {}),
};
const metrics = {frame: {x: 0, y: 0, width: 390, height: 800}, insets: {top: 0, left: 0, right: 0, bottom: 0}};
let r: ReactTestRenderer | null = null;
async function open(thread: any) {
  Object.keys(mockThread).forEach(k => delete mockThread[k]);
  Object.assign(mockThread, {list: [], more: false, newer: false, loading: false, loaded: false, ...thread});
  await act(async () => {
    r = create(
      <SafeAreaProvider initialMetrics={metrics}>
        <ChatScreen navigation={navigation} route={{key: 'c', name: 'Chat', params: {id: 'd1'}} as any} />
      </SafeAreaProvider>,
    );
  });
  return r!;
}
const texts = (tree: ReactTestRenderer) =>
  tree.root.findAllByType(Text).map(n => [n.props.children].flat().join(''));
// The drawn placeholder (its native view, not the components around it).
const skeletons = (tree: ReactTestRenderer) =>
  tree.root.findAll(n => typeof n.type === 'string' && n.props.testID === 'messages-skeleton');

beforeEach(() => {
  jest.clearAllMocks();
});
afterEach(async () => {
  if (r) await act(async () => r!.unmount());
  r = null;
});

describe('opening a chat', () => {
  it('shows what the phone saved at once while the server is asked again, with no spinner', async () => {
    // Restored at start (stale): the screen asks the server, and shows the saved messages meanwhile.
    const tree = await open({list: saved(), loaded: true, stale: true, loading: true, more: true});
    expect(mockMessenger.loadMessages).toHaveBeenCalledWith('d1');
    const all = texts(tree);
    expect(all.some(x => x.includes('Saved hello'))).toBe(true);
    expect(all.some(x => x.includes('Saved reply'))).toBe(true);
    expect(skeletons(tree)).toHaveLength(0);
    expect(tree.root.findAllByType(ActivityIndicator)).toHaveLength(0);
  });

  it('shows placeholder bubbles only when nothing of the chat is on the phone', async () => {
    const tree = await open({list: [], loaded: false, loading: true});
    expect(skeletons(tree)).toHaveLength(1);
    expect(tree.root.findAllByType(ActivityIndicator)).toHaveLength(0);
  });

  it('shows a message from a notification over no placeholder while the chat first loads', async () => {
    // A notification opened for a chat with nothing else saved: its message is already in the
    // chat (seeded), and the list sees through to the placeholder, so the placeholder stays off.
    const seeded = msg({id: 'n1', sender: SARA, body: 'From the notification', createdAt: at(1), seeded: true});
    const tree = await open({list: [seeded], loaded: false, loading: true});
    expect(mockMessenger.loadMessages).toHaveBeenCalledWith('d1');
    expect(skeletons(tree)).toHaveLength(0);
    expect(texts(tree).some(x => x.includes('From the notification'))).toBe(true);
    // The rest of the chat is on its way: the small spinner above the message.
    expect(tree.root.findAllByType(ActivityIndicator)).toHaveLength(1);
  });

  it('shows a message being sent in a chat not loaded yet, with nothing else drawn', async () => {
    const sending = msg({id: 'local-1', clientId: 'c1', sender: ME, body: 'On its way', createdAt: at(0), pending: true});
    const tree = await open({list: [sending], loaded: false, loading: false});
    expect(skeletons(tree)).toHaveLength(0);
    expect(tree.root.findAllByType(ActivityIndicator)).toHaveLength(0);
    expect(texts(tree).some(x => x.includes('On its way'))).toBe(true);
  });

  it('shows a spinner above the messages only while older ones load', async () => {
    const tree = await open({list: saved(), loaded: true, stale: false, loading: true, loadingOlder: true, more: true});
    expect(skeletons(tree)).toHaveLength(0);
    expect(tree.root.findAllByType(ActivityIndicator)).toHaveLength(1);
    expect(texts(tree).some(x => x.includes('Saved hello'))).toBe(true);
  });
});
