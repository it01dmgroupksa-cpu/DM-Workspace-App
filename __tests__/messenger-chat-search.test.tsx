import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestInstance, type ReactTestRenderer} from 'react-test-renderer';
import {BackHandler, StyleSheet, Text, TextInput} from 'react-native';
import {SafeAreaProvider} from 'react-native-safe-area-context';

// Searching inside a chat, as in WhatsApp: the header becomes a search bar that searches as
// you type, shows "1 of 4", steps with ▲ / ▼ and marks the words in the bubbles. This phone's
// messages are searched at once (also offline); the panel's matches are added when it answers.

const ME = 'me@dm.sa';
const SARA = 'sara@dm.sa';
const at = (h: number) => `2026-12-01T${String(h).padStart(2, '0')}:00:00.000Z`;
const msg = (over: any) => ({conversationId: 'd1', kind: 'text', body: '', reactions: [], ...over});
const initial = () => [
  msg({id: 'm1', sender: SARA, body: 'Quarterly report draft', createdAt: at(8)}),
  msg({id: 'm2', sender: ME, body: 'hello', createdAt: at(9)}),
  msg({id: 'm3', sender: SARA, kind: 'file', file: {name: 'Budget-Report.pdf', size: 1000, mime: 'application/pdf', url: 'https://x/y'}, createdAt: at(10)}),
  msg({id: 'm4', sender: ME, body: 'Here is the *final report* now', createdAt: at(11)}),
  msg({id: 'm5', sender: SARA, body: 'وصلت المُدِيرَة', createdAt: at(12)}),
];
const mockThread: any = {list: initial(), loaded: true, stale: false, loading: false, more: true, newer: false};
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
    active: 'd1',
    connection: 'online',
    agent: null,
    limits: {editMinutes: 15, deleteForAllHours: 48, callsEnabled: false, translation: false},
  },
  thread: () => mockThread,
  isBlocked: () => false,
  blockedCount: () => 0,
  // The chat's messages saved on this phone (read from disk), newest first.
  searchSaved: jest.fn(async (_query: string, _id?: string, _cancelled?: () => boolean) => [] as any[]),
  peopleVersion: () => 1,
  draftOf: () => '',
  setDraft: jest.fn(),
  setActive: jest.fn(),
  leave: jest.fn(),
  loadMessages: jest.fn(async () => true),
  loadDay: jest.fn(async (_id: string, _from: number) => null as any),
  refreshPresence: jest.fn(),
  setNearBottom: jest.fn(),
  markRead: jest.fn(),
  sendTyping: jest.fn(),
};
// The panel's matches: the three loaded ones and one far back in the history.
const mockFound = {results: [] as any[]};
jest.mock('../src/messenger/store', () => ({
  useMessenger: () => ({messenger: mockMessenger, version: 1}),
  useMessengerActions: () => null,
}));
jest.mock('../src/messenger/api', () => ({
  relay: jest.fn(async (operation: string) => (operation === 'messages.find' ? mockFound : {})),
}));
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
jest.mock('react-native-modal-datetime-picker', () => ({__esModule: true, default: () => null}));

import {ChatScreen} from '../src/messenger/screens/ChatScreen';
import {relay} from '../src/messenger/api';
import {hitStyle} from '../src/messenger/components/Highlight';
import DateTimePickerModal from 'react-native-modal-datetime-picker';

const navigation: any = {
  navigate: jest.fn(),
  goBack: jest.fn(),
  canGoBack: () => true,
  addListener: jest.fn(() => () => {}),
};
const metrics = {frame: {x: 0, y: 0, width: 390, height: 800}, insets: {top: 0, left: 0, right: 0, bottom: 0}};
let r: ReactTestRenderer;
let back: (() => boolean) | null = null;
beforeEach(async () => {
  mockThread.list = initial();
  mockMessenger.state.connection = 'online';
  mockFound.results = [
    {id: 'm4', sender: ME, body: 'Here is the *final report* now', createdAt: at(11), match: 'text'},
    {id: 'm3', sender: SARA, body: '', file: 'Budget-Report.pdf', createdAt: at(10), match: 'file'},
    {id: 'm1', sender: SARA, body: 'Quarterly report draft', createdAt: at(8), match: 'text'},
    {id: 'old1', sender: SARA, body: 'the first report', createdAt: '2026-10-01T08:00:00.000Z', match: 'text'},
  ];
  jest.clearAllMocks();
  back = null;
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler: any) => {
    back = handler;
    return {remove: () => (back = back === handler ? null : back)};
  });
  await act(async () => {
    r = create(
      <SafeAreaProvider initialMetrics={metrics}>
        <ChatScreen navigation={navigation} route={{key: 'c', name: 'Chat', params: {id: 'd1'}} as any} />
      </SafeAreaProvider>,
    );
  });
});
afterEach(async () => {
  await act(async () => r.unmount());
  jest.restoreAllMocks();
});

const bubble = (id: string) =>
  r.root.findAll(n => n.props.m?.id === id && typeof n.props.onSelect === 'function')[0];
const label = (name: string) =>
  r.root.findAll(n => n.props.accessibilityLabel === name && typeof n.props.onPress === 'function')[0];
const press = async (node: ReactTestInstance | undefined) => {
  expect(node).toBeTruthy();
  await act(async () => {
    node!.props.onPress();
  });
};
const texts = () =>
  r.root.findAllByType(Text).map(t => [t.props.children].flat(3).filter(x => typeof x === 'string').join(''));
// Typing in the search bar, then the moment the bar waits for typing to stop.
const type = async (text: string) => {
  await act(async () => {
    r.root.findByType(TextInput).props.onChangeText(text);
  });
  await act(() => new Promise(done => setTimeout(done, 350)));
};
// The wait before the phone's saved messages are read.
const scanned = () => act(() => new Promise(done => setTimeout(done, 300)));
// The words marked in a bubble, with whether each is bold.
const marks = (id: string) =>
  bubble(id)
    .findAllByType(Text)
    .filter(t => [t.props.style].flat(5).includes(hitStyle))
    .map(t => {
      const style = StyleSheet.flatten(t.props.style);
      return `${[t.props.children].flat().join('')}${style.fontWeight === '700' ? ' (bold)' : ''}`;
    });
const finds = () => (relay as jest.Mock).mock.calls.filter(c => c[0] === 'messages.find');

describe('going to a date', () => {
  // The calendar in the search bar, then a day chosen in it (with a time of day, as phones give).
  const pick = async (day: Date) => {
    await press(label('Go to a date'));
    const picker = r.root.findByType(DateTimePickerModal as any);
    expect(+picker.props.maximumDate).toBeLessThanOrEqual(Date.now());
    await act(async () => picker.props.onConfirm(day));
    await act(() => new Promise(done => setTimeout(done, 100)));
  };
  it('opens the calendar, asks from midnight of that day and marks the message it goes to', async () => {
    mockMessenger.loadDay.mockImplementation(async () => mockThread.list[1]);
    await press(label('Search this chat'));
    await pick(new Date(2026, 11, 1, 17, 45));
    expect(mockMessenger.loadDay).toHaveBeenCalledWith('d1', +new Date(2026, 11, 1));
    expect(r.root.findAllByType(DateTimePickerModal as any)).toHaveLength(0);
    expect(bubble('m2').props.highlight).toBe(true);
    expect(mockMessenger.loadMessages).not.toHaveBeenCalledWith('d1', expect.objectContaining({around: 'm2'}));
    expect(texts().join('|')).not.toContain('No messages');
  });
  it('says so when the day has no messages, when nothing came after it, and when offline', async () => {
    await press(label('Search this chat'));
    mockMessenger.loadDay.mockImplementation(async () => mockThread.list[0]);
    await pick(new Date(2026, 10, 20));
    expect(texts().join('|')).toMatch(/No messages on .*20.*Showing /);
    mockMessenger.loadDay.mockImplementation(async () => 'none');
    await pick(new Date(2026, 11, 20));
    expect(texts().join('|')).toContain('No messages on or after');
    mockMessenger.loadDay.mockImplementation(async () => null);
    await pick(new Date(2026, 11, 1));
    expect(texts().join('|')).toContain("Couldn't open that date");
  });
  it('does nothing once the search is closed', async () => {
    let answer: (m: any) => void = () => {};
    mockMessenger.loadDay.mockImplementation(() => new Promise(done => (answer = done)));
    await press(label('Search this chat'));
    await pick(new Date(2026, 11, 1));
    await press(label('Close search'));
    await act(async () => answer(mockThread.list[1]));
    await act(() => new Promise(done => setTimeout(done, 100)));
    expect(bubble('m2').props.highlight).toBeFalsy();
  });
});

describe('searching a chat', () => {
  it('searches as you type, goes to the newest match and marks the words in the bubbles', async () => {
    await press(label('Search this chat'));
    await type('REPORT');
    expect(finds()).toEqual([['messages.find', {conversationId: 'd1', query: 'REPORT'}]]);
    expect(texts()).toContain('1 of 4');
    // Only the matching bubbles get the search; the others stay as they were.
    expect(bubble('m4').props.match).toBe('REPORT');
    expect(bubble('m3').props.match).toBe('REPORT');
    expect(bubble('m1').props.match).toBe('REPORT');
    expect(bubble('m2').props.match).toBeUndefined();
    expect(bubble('m5').props.match).toBeUndefined();
    // Marked as written, keeping its bold; the file's name too.
    expect(marks('m4')).toEqual(['report (bold)']);
    expect(marks('m3')).toEqual(['Report']);
    expect(marks('m1')).toEqual(['report']);
    // The newest match flashes (the chat went to it).
    expect(bubble('m4').props.highlight).toBe(true);
    // No pop-up of results any more.
    expect(texts().some(t => /found/.test(t))).toBe(false);
  });

  it('steps to older and newer matches, loading the history around one far back', async () => {
    await press(label('Search this chat'));
    await type('report');
    await press(label('Older match'));
    expect(texts()).toContain('2 of 4');
    expect(bubble('m3').props.highlight).toBe(true);
    await press(label('Older match'));
    expect(texts()).toContain('3 of 4');
    await press(label('Older match'));
    expect(texts()).toContain('4 of 4');
    // Not on the phone: the chat loads the part of the history around it.
    expect(mockMessenger.loadMessages).toHaveBeenCalledWith('d1', {around: 'old1', at: '2026-10-01T08:00:00.000Z'});
    // The oldest: ▲ stops there.
    expect(label('Older match').props.disabled).toBe(true);
    await press(label('Newer match'));
    expect(texts()).toContain('3 of 4');
    expect(bubble('m1').props.highlight).toBe(true);
  });

  it('matches Arabic without its vowels', async () => {
    await press(label('Search this chat'));
    await type('مديره');
    expect(bubble('m5').props.match).toBe('مديره');
    expect(marks('m5')).toEqual(['مُدِيرَة']);
  });

  it('searches the messages on this phone when offline, and says so', async () => {
    mockMessenger.state.connection = 'offline';
    await press(label('Search this chat'));
    await type('report');
    expect(finds()).toEqual([]);
    expect(texts()).toContain('1 of 3');
    expect(texts()).toContain('Showing messages on this phone');
    expect(label('Newer match').props.disabled).toBe(true);
    await press(label('Older match'));
    expect(texts()).toContain('2 of 3');
  });

  it('adds the chat’s saved history that is not loaded, once each, before the panel answers', async () => {
    const saved = (id: string, body: string, createdAt: string) => msg({id, sender: SARA, body, createdAt});
    // One far back that the panel has too, and one only this phone has.
    mockMessenger.searchSaved.mockImplementation(async () => [
      saved('old1', 'the first report', '2026-10-01T08:00:00.000Z'),
      saved('disk1', 'an older report', '2026-09-01T08:00:00.000Z'),
      saved('m4', 'stale copy of the report', at(11)),
    ]);
    await press(label('Search this chat'));
    await type('report');
    await scanned();
    expect(mockMessenger.searchSaved).toHaveBeenCalledWith('report', 'd1', expect.any(Function));
    expect(texts()).toContain('1 of 5');
    mockMessenger.searchSaved.mockImplementation(async () => []);
  });

  it('shows the saved history when offline', async () => {
    mockMessenger.state.connection = 'offline';
    mockMessenger.searchSaved.mockImplementation(async () => [msg({id: 'disk1', sender: SARA, body: 'an older report', createdAt: '2026-09-01T08:00:00.000Z'})]);
    await press(label('Search this chat'));
    await type('report');
    await scanned();
    expect(texts()).toContain('1 of 4');
    expect(texts()).toContain('Showing messages on this phone');
    mockMessenger.searchSaved.mockImplementation(async () => []);
  });

  it('reads the saved messages once typing pauses, and tells a stale scan to stop', async () => {
    mockMessenger.state.connection = 'offline';
    await press(label('Search this chat'));
    await act(async () => {
      for (const text of ['re', 'rep', 'repo', 'repor'])
        r.root.findByType(TextInput).props.onChangeText(text);
    });
    await act(() => new Promise(done => setTimeout(done, 350)));
    await scanned();
    expect(mockMessenger.searchSaved).toHaveBeenCalledTimes(1);
    const cancelled = mockMessenger.searchSaved.mock.calls[0][2] as () => boolean;
    expect(cancelled()).toBe(false);
    await press(label('Close search'));
    expect(cancelled()).toBe(true);
  });

  it('says so when the panel can’t be asked, and shows nothing found as "No results"', async () => {
    (relay as jest.Mock).mockImplementationOnce(async () => {
      throw new Error('Network request failed');
    });
    await press(label('Search this chat'));
    await type('report');
    expect(texts()).toContain('1 of 3');
    expect(texts()).toContain('Showing messages on this phone');
    mockFound.results = [];
    await type('zzz');
    expect(texts()).toContain('No results');
  });

  it('closes with ✕ or Back, and the bubbles are no longer marked', async () => {
    await press(label('Search this chat'));
    await type('report');
    await press(label('Close search'));
    expect(r.root.findAllByType(TextInput)).toHaveLength(0);
    expect(bubble('m4').props.match).toBeUndefined();
    await press(label('Search this chat'));
    await type('report');
    expect(back).toBeTruthy();
    await act(async () => {
      back!();
    });
    expect(r.root.findAllByType(TextInput)).toHaveLength(0);
  });
});
