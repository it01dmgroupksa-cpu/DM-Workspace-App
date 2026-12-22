import {afterEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import {ActivityIndicator, Alert, AppState, Text, TextInput} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
// The chat list's status pill needs safe-area insets; the library's own Jest mock gives them.
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

// The chat list draws: filter chips, ticks on my last message, who is typing in a
// group, the Archived row's unread count, and the empty state's button.

const ME = 'me@dm.sa';
const mockConvs = new Map<string, any>([
  ['d1', {id: 'd1', kind: 'direct', peer: 'sara@dm.sa', role: 'member', pinned: false, archived: false, unread: 0, memberCount: 2, createdAt: '2026-11-01T00:00:00Z', othersReadAt: '2026-12-03T09:00:00Z', last: {id: 'l1', sender: ME, kind: 'text', body: 'See you', at: '2026-12-03T08:00:00Z'}}],
  ['g1', {id: 'g1', kind: 'group', title: 'Sales', role: 'member', pinned: false, archived: false, unread: 3, memberCount: 5, createdAt: '2026-11-01T00:00:00Z', last: {id: 'l2', sender: 'omar@dm.sa', kind: 'file', file: 'visit.mp4', at: '2026-12-03T08:30:00Z'}}],
  ['a1', {id: 'a1', kind: 'group', title: 'Old', role: 'member', pinned: false, archived: true, unread: 1, memberCount: 3, createdAt: '2026-11-01T00:00:00Z'}],
]);
const mockMessenger: any = {
  me: ME,
  convs: mockConvs,
  people: new Map([
    ['sara@dm.sa', {user: 'sara@dm.sa', name: 'Sara Ali'}],
    ['omar@dm.sa', {user: 'omar@dm.sa', name: 'Omar Khan'}],
    // In the directory, no chat yet.
    ['huda@dm.sa', {user: 'huda@dm.sa', name: 'Huda Saleh', designation: 'Accountant', department: 'Finance'}],
  ]),
  typing: new Map([['g1', new Map([['omar@dm.sa', 1]])]]),
  liveCalls: new Map(),
  // The messages on this phone, searched before the panel answers.
  threads: new Map<string, any>(),
  state: {ready: true, error: '', active: null, limits: {callsEnabled: true}, agent: null, connection: 'online', bots: ['durar-requests', 'durar-assistant'], generalRequests: null},
  isBlocked: () => false,
  // Messages saved on this phone (read from disk), newest first.
  searchSaved: jest.fn(async (_query: string, _id?: string, _cancelled?: () => boolean) => [] as any[]),
  draftOf: () => '',
  pendingCount: () => 0,
  settings: jest.fn(async () => {}),
  markChatRead: jest.fn(),
  resync: jest.fn(async () => {}),
  refreshListPresence: jest.fn(async () => {}),
  requestHistory: jest.fn(async () => {}),
  openDirect: jest.fn(async () => 'new1'),
  onCalls: jest.fn(() => () => {}),
};
jest.mock('../src/messenger/store', () => ({
  useMessenger: () => ({messenger: mockMessenger, version: 1}),
}));
// The voice note "now playing" bar (voice.ts) has its own tests; it needs navigation.
jest.mock('../src/messenger/components/NowPlaying', () => ({NowPlaying: () => null}));
jest.mock('../src/messenger/session', () => ({useChatSession: () => ({signOut: jest.fn()})}));
const mockCalls: any[] = [];
const mockFound = {results: [] as any[]};
jest.mock('../src/messenger/api', () => ({
  relay: jest.fn(async (operation: string) =>
    operation === 'calls.list' ? {calls: mockCalls} : operation === 'messages.search' ? mockFound : {results: []},
  ),
}));
const mockStart = jest.fn();
jest.mock('../src/messenger/calls', () => ({
  useCalls: () => ({start: mockStart, join: jest.fn(), current: null}),
}));
jest.mock('../src/messenger/components/ConnectionBar', () => ({ConnectionBar: () => null}));
jest.mock('../src/messenger/components/Avatar', () => ({Avatar: () => null}));

import {ChatsScreen} from '../src/messenger/screens/ChatsScreen';
import {relay} from '../src/messenger/api';

// The first draw loads the whole chat list screen, slow on a busy machine.
jest.setTimeout(30_000);

const nav = (): any => ({
  navigate: jest.fn(),
  canGoBack: () => false,
  goBack: jest.fn(),
  isFocused: () => true,
  addListener: jest.fn(() => () => {}),
});
// Every screen drawn is taken down after its test, so no late answer redraws it.
const drawn: ReactTestRenderer[] = [];
const draw = (navigation: any) => {
  const r = create(<ChatsScreen navigation={navigation} route={{} as any} />);
  drawn.push(r);
  return r;
};
afterEach(async () => {
  await act(async () => {
    while (drawn.length) drawn.pop()!.unmount();
  });
});
// Each text as shown, the marked parts inside it included.
const shown = (r: ReactTestRenderer) => {
  const flat = (n: any): string => n.children.map((c: any) => (typeof c === 'string' ? c : flat(c))).join('');
  return r.root.findAllByType(Text).map(flat);
};
const texts = (r: ReactTestRenderer) =>
  r.root.findAllByType(Text).map(t => [t.props.children].flat(3).filter(x => typeof x === 'string' || typeof x === 'number').join(''));

describe('chat list screen', () => {
  it('draws the chips, ticks, typing, preview labels and archived count', async () => {
    let r!: ReactTestRenderer;
    const navigation = nav();
    await act(async () => {
      r = draw(navigation);
    });
    const all = texts(r);
    expect(all).toEqual(expect.arrayContaining(['All', 'Unread', 'Groups', 'Omar is typing…', 'See you', 'Archived', '1']));
    // My last message in the direct chat was read: blue double tick.
    expect(r.root.findAll(n => n.props.accessibilityLabel === 'read').length).toBeGreaterThan(0);
    // Sign out moved into the ⋮ menu.
    expect(r.root.findAll(n => n.props.accessibilityLabel === 'Sign out of Messenger')).toHaveLength(0);
    expect(r.root.findAll(n => n.props.accessibilityLabel === 'More options').length).toBeGreaterThan(0);
  });

  it('shows placeholder rows only when the phone has no chats saved, never a spinner', async () => {
    const saved = mockMessenger.state;
    try {
      // Still reading the phone (a moment): nothing yet.
      mockMessenger.state = {...saved, ready: false, savedChecked: false};
      let r!: ReactTestRenderer;
      await act(async () => {
        r = draw(nav());
      });
      expect(r.root.findAll(n => n.props.testID === 'chats-skeleton')).toHaveLength(0);
      expect(texts(r)).toContain('Messenger');
      // Nothing saved on this phone: placeholder rows until the server answers.
      mockMessenger.state = {...saved, ready: false, savedChecked: true};
      await act(async () => {
        r.update(<ChatsScreen navigation={nav()} route={{} as any} />);
      });
      expect(r.root.findAll(n => n.props.testID === 'chats-skeleton').length).toBeGreaterThan(0);
      expect(r.root.findAllByType(ActivityIndicator)).toHaveLength(0);
      // The server couldn't be reached: the reason and Try again instead.
      mockMessenger.state = {...saved, ready: false, savedChecked: true, error: 'No connection.'};
      await act(async () => {
        r.update(<ChatsScreen navigation={nav()} route={{} as any} />);
      });
      expect(r.root.findAll(n => n.props.testID === 'chats-skeleton')).toHaveLength(0);
      expect(texts(r)).toContain('No connection.');
    } finally {
      mockMessenger.state = saved;
    }
  });

  it('draws each row on a solid background, so a swipe action never shows through the names', async () => {
    let r!: ReactTestRenderer;
    const navigation = nav();
    await act(async () => {
      r = draw(navigation);
    });
    const rows = r.root.findAll(n => typeof n.type === 'string' && n.props.accessibilityLabel === 'Chat: Sara Ali');
    expect(rows.length).toBeGreaterThan(0);
    const style = Object.assign({}, ...[rows[0].props.style].flat(5).filter(Boolean));
    expect(style.backgroundColor).toBe('#fff');
  });

  it('lists colleagues without a chat under Contacts when searching, and opens a chat with them', async () => {
    let r!: ReactTestRenderer;
    const navigation = nav();
    await act(async () => {
      r = draw(navigation);
    });
    // By job title; Sara already has a chat, so she is not a contact.
    await act(async () => {
      r.root.findByType(TextInput).props.onChangeText('accountant');
    });
    expect(texts(r)).toEqual(expect.arrayContaining(['Contacts', 'Huda Saleh', 'Accountant · Finance']));
    await act(async () => {
      r.root.findByType(TextInput).props.onChangeText('sara');
    });
    expect(texts(r)).not.toContain('Contacts');
    await act(async () => {
      r.root.findByType(TextInput).props.onChangeText('fin');
    });
    const contact = r.root.findAll(n => typeof n.props.onPress === 'function' && n.props.accessibilityLabel === 'Contact: Huda Saleh')[0];
    await act(async () => {
      await contact.props.onPress();
    });
    expect(mockMessenger.openDirect).toHaveBeenCalledWith('huda@dm.sa');
    expect(navigation.navigate).toHaveBeenCalledWith('Chat', {id: 'new1'});
  });

  it('finds messages on this phone at once and the panel’s after, file names too, with the words marked', async () => {
    const msg = (over: any) => ({kind: 'text', body: '', reactions: [], ...over});
    mockMessenger.threads.set('d1', {
      list: [
        msg({id: 'p1', conversationId: 'd1', sender: 'sara@dm.sa', body: 'The tender closes Friday', createdAt: '2026-12-03T07:00:00.000Z'}),
        msg({id: 'p2', conversationId: 'd1', sender: ME, body: 'lunch?', createdAt: '2026-12-03T07:30:00.000Z'}),
      ],
    });
    mockFound.results = [
      {id: 's1', conversationId: 'g1', sender: 'omar@dm.sa', body: '', file: 'Tender-Docs.pdf', match: 'file', createdAt: '2026-12-03T08:00:00.000Z'},
      {id: 'p1', conversationId: 'd1', sender: 'sara@dm.sa', body: 'The tender closes Friday', match: 'text', createdAt: '2026-12-03T07:00:00.000Z'},
    ];
    let r!: ReactTestRenderer;
    const navigation = nav();
    await act(async () => {
      r = draw(navigation);
    });
    const marked = () =>
      r.root
        .findAllByType(Text)
        .filter(t => t.props.style && [t.props.style].flat(5).some((x: any) => x?.backgroundColor === 'rgba(255, 200, 0, 0.5)'))
        .map(t => [t.props.children].flat().join(''));
    await act(async () => {
      r.root.findByType(TextInput).props.onChangeText('TENDER');
    });
    // This phone's match shows before the panel answers.
    expect(texts(r)).toEqual(expect.arrayContaining(['Messages', 'Searching messages…']));
    expect(marked()).toEqual(['tender']);
    await act(() => new Promise(done => setTimeout(done, 400)));
    expect(texts(r)).not.toContain('Searching messages…');
    // Newest first, once each: the document found by its name, then the text.
    const previews = shown(r);
    expect(previews.indexOf('📎 Tender-Docs.pdf')).toBeGreaterThan(-1);
    expect(previews.indexOf('📎 Tender-Docs.pdf')).toBeLessThan(previews.indexOf('The tender closes Friday'));
    expect(previews.filter(t => t === 'The tender closes Friday')).toHaveLength(1);
    expect(marked()).toEqual(['Tender', 'tender']);
    mockMessenger.threads.clear();
    mockFound.results = [];
  });

  it('searches only this phone’s messages when offline, and says so', async () => {
    mockMessenger.state.connection = 'offline';
    mockMessenger.threads.set('d1', {
      list: [{id: 'p1', conversationId: 'd1', kind: 'file', body: '', reactions: [], sender: 'sara@dm.sa', file: {name: 'Tender.pdf', size: 1}, createdAt: '2026-12-03T07:00:00.000Z'}],
    });
    let r!: ReactTestRenderer;
    await act(async () => {
      r = draw(nav());
    });
    await act(async () => {
      r.root.findByType(TextInput).props.onChangeText('tender');
    });
    await act(() => new Promise(done => setTimeout(done, 400)));
    expect(shown(r)).toEqual(expect.arrayContaining(['Messages', 'Showing messages on this phone', '📎 Tender.pdf']));
    expect(texts(r)).not.toContain('Searching messages…');
    mockMessenger.state.connection = 'online';
    mockMessenger.threads.clear();
  });

  describe('messages saved on the phone', () => {
    const saved = (id: string, body: string, createdAt: string) => ({id, conversationId: 'd1', kind: 'text', body, reactions: [], sender: 'sara@dm.sa', createdAt});
    const typeQuery = async (r: ReactTestRenderer, text: string) =>
      act(async () => {
        r.root.findByType(TextInput).props.onChangeText(text);
      });
    afterEach(() => {
      mockMessenger.searchSaved.mockImplementation(async () => []);
      mockMessenger.state.connection = 'online';
      mockFound.results = [];
    });

    it('shows them before the panel answers, and the panel’s version replaces the same message', async () => {
      mockMessenger.searchSaved.mockImplementation(async () => [
        saved('s1', 'old tender notes', '2026-11-01T07:00:00.000Z'),
        saved('s2', 'tender (saved copy)', '2026-11-02T07:00:00.000Z'),
      ]);
      mockFound.results = [{id: 's2', conversationId: 'd1', sender: 'sara@dm.sa', body: 'tender (panel copy)', match: 'text', createdAt: '2026-11-02T07:00:00.000Z'}];
      let r!: ReactTestRenderer;
      await act(async () => {
        r = draw(nav());
      });
      await typeQuery(r, 'tender');
      // The disk scan waits for typing to pause (250 ms), the panel 350 ms.
      await act(() => new Promise(done => setTimeout(done, 290)));
      expect(shown(r)).toEqual(expect.arrayContaining(['old tender notes', 'tender (saved copy)']));
      await act(() => new Promise(done => setTimeout(done, 400)));
      const previews = shown(r);
      expect(previews).toContain('old tender notes');
      expect(previews).toContain('tender (panel copy)');
      expect(previews).not.toContain('tender (saved copy)');
    });

    it('still shows them when the panel cannot be reached', async () => {
      mockMessenger.searchSaved.mockImplementation(async () => [saved('s1', 'old tender notes', '2026-11-01T07:00:00.000Z')]);
      const was = (relay as jest.Mock).getMockImplementation()!;
      (relay as jest.Mock).mockImplementation((async (operation: string) => {
        if (operation === 'messages.search') throw new Error('Network request failed');
        return was(operation);
      }) as any);
      let r!: ReactTestRenderer;
      await act(async () => {
        r = draw(nav());
      });
      await typeQuery(r, 'tender');
      await act(() => new Promise(done => setTimeout(done, 400)));
      (relay as jest.Mock).mockImplementation(was);
      expect(shown(r)).toEqual(expect.arrayContaining(['old tender notes', 'Showing messages on this phone']));
    });

    it('reads the disk once typing pauses, not on every keystroke', async () => {
      let r!: ReactTestRenderer;
      await act(async () => {
        r = draw(nav());
      });
      mockMessenger.searchSaved.mockClear();
      await act(async () => {
        for (const text of ['te', 'ten', 'tend', 'tende', 'tender']) r.root.findByType(TextInput).props.onChangeText(text);
      });
      await act(() => new Promise(done => setTimeout(done, 300)));
      expect(mockMessenger.searchSaved).toHaveBeenCalledTimes(1);
      expect(mockMessenger.searchSaved.mock.calls[0][0]).toBe('tender');
    });

    it('discards a slow disk search once the words have changed, and tells it to stop', async () => {
      let release!: (list: any[]) => void;
      mockMessenger.searchSaved.mockImplementation((query: string) =>
        query === 'tender' ? new Promise(done => (release = done)) : Promise.resolve([saved('b1', 'budget sheet', '2026-11-03T07:00:00.000Z')]),
      );
      let r!: ReactTestRenderer;
      await act(async () => {
        r = draw(nav());
      });
      await typeQuery(r, 'tender');
      await act(() => new Promise(done => setTimeout(done, 300)));
      const cancelled = mockMessenger.searchSaved.mock.calls.at(-1)![2] as () => boolean;
      expect(cancelled()).toBe(false);
      await typeQuery(r, 'budget');
      expect(cancelled()).toBe(true);
      await act(() => new Promise(done => setTimeout(done, 300)));
      await act(async () => {
        release([saved('t1', 'tender from the past', '2026-11-01T07:00:00.000Z')]);
      });
      expect(shown(r)).toContain('budget sheet');
      expect(shown(r)).not.toContain('tender from the past');
    });
  });

  it('refreshes the green dots while the list shows, and not in the background', async () => {
    // The test renderer's AppState has no state: set it as on a phone.
    const original = AppState.currentState;
    (AppState as any).currentState = 'active';
    mockMessenger.refreshListPresence.mockClear();
    await act(async () => {
      draw(nav());
    });
    expect(mockMessenger.refreshListPresence).toHaveBeenCalledTimes(1);
    (AppState as any).currentState = 'background';
    mockMessenger.refreshListPresence.mockClear();
    await act(async () => {
      draw(nav());
    });
    expect(mockMessenger.refreshListPresence).not.toHaveBeenCalled();
    (AppState as any).currentState = original;
  });

  it('shows the Calls tab with a missed-calls badge, folded repeats and call back', async () => {
    await AsyncStorage.setItem(`messenger.${ME}.callsSeenAt`, JSON.stringify(Date.parse('2026-12-01T00:00:00Z')));
    const missed = (id: string, at: string) => ({
      id, conversationId: 'd1', conversationKind: 'direct', video: false, startedBy: 'sara@dm.sa', startedAt: at,
      answeredAt: null, endedAt: at, endReason: 'missed',
      members: [{user: 'sara@dm.sa', state: 'joined'}, {user: ME, state: 'missed'}],
    });
    mockCalls.splice(0, mockCalls.length, missed('c2', '2026-12-03T10:05:00Z'), missed('c1', '2026-12-03T10:00:00Z'));
    let r!: ReactTestRenderer;
    const navigation = nav();
    await act(async () => {
      r = draw(navigation);
    });
    const tab = () => r.root.findAll(n => typeof n.props.onPress === 'function' && n.props.accessibilityRole === 'tab' && /^Calls/.test(n.props.accessibilityLabel))[0];
    expect(tab().props.accessibilityLabel).toBe('Calls, 2 missed');
    await act(async () => {
      tab().props.onPress();
    });
    // Opening the tab clears the badge; the two missed calls are one row.
    expect(tab().props.accessibilityLabel).toBe('Calls');
    expect(texts(r)).toContain('Sara Ali (2)');
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const callBack = r.root.findAll(n => typeof n.props.onPress === 'function' && n.props.accessibilityLabel === 'Call Sara Ali')[0];
    await act(async () => {
      callBack.props.onPress();
    });
    expect(alert.mock.calls[0][1]).toBe('Call Sara Ali?');
    const buttons = alert.mock.calls[0][2] as any[];
    buttons.find(b => b.text === 'Call').onPress();
    expect(mockStart).toHaveBeenCalledWith('d1', false);
    // The row opens the chat.
    const row = r.root.findAll(n => typeof n.props.onPress === 'function' && /^Missed voice call, Sara Ali/.test(n.props.accessibilityLabel || ''))[0];
    await act(async () => {
      row.props.onPress();
    });
    expect(navigation.navigate).toHaveBeenCalledWith('Chat', {id: 'd1'});
    alert.mockRestore();
  });

  it('Services: the bots with a chat, their unread count, New request and My requests', async () => {
    const bot = (id: string, peer: string, unread: number) => ({id, kind: 'direct', peer, role: 'member', pinned: false, archived: false, unread, memberCount: 2, createdAt: '2026-11-01T00:00:00Z'});
    mockConvs.set('b1', bot('b1', 'durar-assistant', 1));
    mockConvs.set('b2', bot('b2', 'durar-requests', 2));
    mockMessenger.state.generalRequests = {conversationId: 'b2', types: ['General Requests'], units: ['Nos']};
    try {
      const navigation = nav();
      let r!: ReactTestRenderer;
      await act(async () => {
        r = draw(navigation);
      });
      const press = (label: string) =>
        act(async () => {
          let node: any = r.root.findAll(n => n.type === (Text as any) && n.props.children === label)[0];
          while (!node.props.onPress) node = node.parent;
          await node.props.onPress();
        });
      // 1 + 2 unread; the colleagues' and groups' messages are not counted here.
      expect(r.root.findAll(n => n.props.accessibilityLabel === 'Services, 3 unread').length).toBeGreaterThan(0);
      await press('Services');
      const all = shown(r);
      expect(all.indexOf('General requests')).toBeLessThan(all.indexOf('Durar Assistant'));
      expect(all.indexOf('General requests')).toBeGreaterThan(-1);
      expect(all).not.toContain('Sara Ali');
      await press('My requests');
      expect(mockMessenger.requestHistory).toHaveBeenCalledTimes(1);
      expect(navigation.navigate).toHaveBeenCalledWith('Chat', {id: 'b2'});
      await press('Open');
      expect(navigation.navigate).toHaveBeenLastCalledWith('Chat', {id: 'b1'});
      await press('New request');
      expect(shown(r)).toContain('New general request');
    } finally {
      mockConvs.delete('b1');
      mockConvs.delete('b2');
      mockMessenger.state.generalRequests = null;
    }
  });
});
