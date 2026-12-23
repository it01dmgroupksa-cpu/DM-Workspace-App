import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestInstance, type ReactTestRenderer} from 'react-test-renderer';
import {Alert, BackHandler} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import {SafeAreaProvider} from 'react-native-safe-area-context';

// Selecting messages in a chat, as in WhatsApp: hold one to select it (its reactions show at
// the top), tap others to add them, and the header becomes Reply, Copy, Forward, Delete and ⋮.

const ME = 'me@dm.sa';
const SARA = 'sara@dm.sa';
const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
// On this phone's clock, so the copied stamps don't depend on the time zone.
const local = (d: number, h: number, min: number) => new Date(2026, 10, d, h, min).toISOString();
const msg = (over: any) => ({conversationId: 'd1', kind: 'text', body: '', reactions: [], ...over});
const initial = () => [
  msg({id: 'sys1', sender: SARA, kind: 'system', body: 'Sara joined', createdAt: local(1, 8, 0)}),
  msg({id: 'm1', sender: SARA, body: 'Hello', createdAt: local(1, 9, 0)}),
  msg({id: 'm2', sender: ME, body: 'Hi Sara', createdAt: local(1, 9, 5)}),
  msg({id: 'm3', sender: ME, body: 'Recent one', createdAt: ago(10)}),
  msg({id: 'm4', sender: SARA, body: 'Recent reply', createdAt: ago(8)}),
  msg({id: 'm5', sender: ME, body: 'Recent two', createdAt: ago(5)}),
];
const mockThread: any = {list: initial(), loaded: true, stale: false, loading: false, more: false, newer: false};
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
  remove: jest.fn(async () => {}),
  discard: jest.fn(),
  react: jest.fn(async () => {}),
  pin: jest.fn(async () => {}),
  edit: jest.fn(async () => {}),
  forward: jest.fn(async (_m: any[], targets: any[], _note?: string) => ({
    chats: targets.length,
    failed: Promise.resolve([] as string[]),
  })),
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
// The forward picker: its chats are chosen from the test.
const mockPicker: {props: any} = {props: null};
jest.mock('../src/messenger/components/Picker', () => ({
  Picker: (props: any) => {
    mockPicker.props = props;
    return null;
  },
}));

import {ChatScreen} from '../src/messenger/screens/ChatScreen';

const navigation: any = {
  navigate: jest.fn(),
  goBack: jest.fn(),
  canGoBack: () => true,
  addListener: jest.fn(() => () => {}),
};
const metrics = {frame: {x: 0, y: 0, width: 390, height: 800}, insets: {top: 0, left: 0, right: 0, bottom: 0}};
const screen = () => (
  <SafeAreaProvider initialMetrics={metrics}>
    <ChatScreen navigation={navigation} route={{key: 'c', name: 'Chat', params: {id: 'd1'}} as any} />
  </SafeAreaProvider>
);
let r: ReactTestRenderer;
let back: (() => boolean) | null = null;
beforeEach(async () => {
  mockThread.list = initial();
  jest.clearAllMocks();
  back = null;
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler: any) => {
    back = handler;
    return {remove: () => (back = back === handler ? null : back)};
  });
  await act(async () => {
    r = create(screen());
  });
});
afterEach(async () => {
  await act(async () => r.unmount());
  jest.restoreAllMocks();
});

const bubble = (id: string) =>
  r.root.findAll(n => n.props.m?.id === id && typeof n.props.onSelect === 'function')[0];
const press = async (node: ReactTestInstance | undefined, how: 'onPress' | 'onLongPress' = 'onPress') => {
  expect(node).toBeTruthy();
  await act(async () => {
    node!.props[how]();
  });
};
// Holding a message: any part of it that answers a hold.
const hold = (id: string) =>
  press(bubble(id).findAll(n => typeof n.props.onLongPress === 'function')[0], 'onLongPress');
// While selecting: the layer over the row.
const tap = (id: string) =>
  press(
    bubble(id).findAll(
      n => /^Select(ed)? message$/.test(n.props.accessibilityLabel || '') && typeof n.props.onPress === 'function',
    )[0],
  );
const button = (label: string) =>
  r.root.findAll(n => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function')[0];
const count = () =>
  r.root.findAll(n => /^\d+ selected$/.test(n.props.accessibilityLabel || '')).map(n => n.props.accessibilityLabel)[0] || null;
const selectedRows = () =>
  r.root.findAll(n => n.props.accessibilityLabel === 'Selected message' && typeof n.props.onPress === 'function').length;

describe('selecting messages in a chat', () => {
  it('holding a message selects it, shows its reactions and the selection bar', async () => {
    expect(count()).toBeNull();
    expect(button('Back')).toBeTruthy();
    await hold('m1');
    expect(count()).toBe('1 selected');
    expect(selectedRows()).toBe(1);
    expect(button('Back')).toBeUndefined();
    expect(button('Cancel selection')).toBeTruthy();
    // One message on the server: Reply, Copy, Forward, Delete; and its reactions at the top.
    for (const label of ['Reply', 'Copy', 'Forward', 'Delete', 'React 👍', 'More reactions'])
      expect(button(label)).toBeTruthy();
    await press(button('React 👍'));
    expect(mockMessenger.react).toHaveBeenCalledWith(expect.objectContaining({id: 'm1'}), '👍');
    // Reacting ends selecting.
    expect(count()).toBeNull();
  });

  it('tapping adds and removes messages; taking out the last one ends selecting', async () => {
    await hold('m1');
    await tap('m2');
    expect(count()).toBe('2 selected');
    // The reactions go after the first change, and Reply is only for one message.
    expect(button('React 👍')).toBeUndefined();
    expect(button('Reply')).toBeUndefined();
    // Holding while selecting also adds or removes.
    await press(
      bubble('m3').findAll(n => n.props.accessibilityLabel === 'Select message')[0],
      'onLongPress',
    );
    expect(count()).toBe('3 selected');
    await tap('m3');
    await tap('m2');
    expect(count()).toBe('1 selected');
    await tap('m1');
    expect(count()).toBeNull();
    expect(button('Back')).toBeTruthy();
  });

  it("doesn't select notices", async () => {
    await hold('m1');
    const sys = bubble('sys1');
    expect(sys.findAll(n => /^Select(ed)? message$/.test(n.props.accessibilityLabel || ''))).toHaveLength(0);
    expect(count()).toBe('1 selected');
  });

  it('copies one message as its text, several as WhatsApp does, oldest first', async () => {
    await hold('m1');
    await press(button('Copy'));
    expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith('Hello');
    expect(count()).toBeNull();
    // Selected newest first; copied oldest first.
    await hold('m2');
    await tap('m1');
    await press(button('Copy'));
    expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith(
      '[01/11/2026, 09:00] Sara Ali: Hello\n[01/11/2026, 09:05] Dana Me: Hi Sara',
    );
  });

  it('opens one message to select a part of its text, or copy all of it', async () => {
    const {Platform, Text} = require('react-native');
    const row = (label: string) => {
      let n: any = r.root.findAll(x => x.type === Text && x.props.children === label)[0];
      while (n && typeof n.props.onPress !== 'function') n = n.parent;
      return n;
    };
    const field = () => r.root.findAll(n => n.props.testID === 'select-text')[0];
    const os = Platform.OS;
    try {
      for (Platform.OS of ['android', 'ios']) {
        await hold('m1');
        await press(button('More options'));
        await press(row('Select text'));
        expect(count()).toBeNull();
        // Android: selectable text. iPhone: a read-only field, where a part can be picked.
        if (Platform.OS === 'android') expect(field().props).toMatchObject({selectable: true, children: 'Hello'});
        else expect(field().props).toMatchObject({value: 'Hello', editable: false, multiline: true});
        await press(row('Copy all'));
        expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith('Hello');
        expect(field()).toBeUndefined();
      }
    } finally {
      Platform.OS = os;
    }
    // Several messages: no ⋮, so no Select text.
    await hold('m1');
    await tap('m2');
    expect(button('More options')).toBeUndefined();
  });

  it('offers Delete for everyone only when every selected message is mine and recent', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const labels = () => ((alert.mock.calls.at(-1)![2] as any[]) || []).map(b => b.text);
    await hold('m3');
    await tap('m5');
    await press(button('Delete'));
    expect(alert.mock.calls.at(-1)![0]).toBe('Delete 2 messages?');
    expect(labels()).toEqual(['Delete for everyone', 'Delete for me', 'Cancel']);
    // Sara's message among them: only for me.
    await tap('m4');
    await press(button('Delete'));
    expect(labels()).toEqual(['Delete for me', 'Cancel']);
    // Mine but too old.
    await tap('m4');
    await tap('m5');
    await tap('m3');
    await hold('m2');
    await press(button('Delete'));
    expect(labels()).toEqual(['Delete for me', 'Cancel']);
  });

  it('deletes every selected message for everyone, then ends selecting', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await hold('m3');
    await tap('m5');
    await press(button('Delete'));
    const buttons = alert.mock.calls.at(-1)![2] as any[];
    await act(async () => {
      buttons.find(b => b.text === 'Delete for everyone').onPress();
    });
    expect(mockMessenger.remove.mock.calls.map((c: any[]) => [c[0].id, c[1]])).toEqual([
      ['m3', true],
      ['m5', true],
    ]);
    expect(count()).toBeNull();
  });

  it('forwards the selected messages oldest first to each chosen chat', async () => {
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await hold('m5');
    await tap('m1');
    await press(button('Forward'));
    expect(count()).toBeNull();
    await act(async () => {
      mockPicker.props.onToggle({conversationId: 'g9'});
    });
    // My own note, sent after them in each chat.
    const note = r.root.findAll(
      n => n.props.accessibilityLabel === 'Add a message' && typeof n.props.onChangeText === 'function',
    )[0];
    await act(async () => note.props.onChangeText('see these'));
    await press(button('Send'));
    expect(mockMessenger.forward).toHaveBeenCalledTimes(1);
    const [messages, targets, text] = mockMessenger.forward.mock.calls[0] as any[];
    expect(messages.map((m: any) => m.id)).toEqual(['m1', 'm5']);
    expect(targets).toEqual([{conversationId: 'g9'}]);
    expect(text).toBe('see these');
    // A confirmation that goes by itself, no pop-up to close.
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(
      r.root.findAll(n => n.props.children === '2 messages forwarded to 1 chat').length,
    ).toBeGreaterThan(0);
  });

  it('forwards to up to 20 chats at once', async () => {
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await hold('m1');
    await press(button('Forward'));
    for (let i = 1; i <= 21; i++)
      await act(async () => {
        mockPicker.props.onToggle({conversationId: `g${i}`});
      });
    expect(mockPicker.props.selected).toHaveLength(20);
    expect(Alert.alert).toHaveBeenCalledWith('Forward', 'You can forward to up to 20 chats at once.');
  });

  it("Android's Back ends selecting", async () => {
    await hold('m1');
    expect(back).toBeTruthy();
    let handled = false;
    await act(async () => {
      handled = back!();
    });
    expect(handled).toBe(true);
    expect(count()).toBeNull();
    // Not selecting: Back is left to the navigator.
    expect(back).toBeNull();
  });

  it('drops a message deleted elsewhere from the selection', async () => {
    await hold('m3');
    await tap('m4');
    expect(count()).toBe('2 selected');
    mockThread.list = mockThread.list.map((m: any) => (m.id === 'm4' ? {...m, deleted: true, body: ''} : m));
    await act(async () => {
      r.update(screen());
    });
    expect(count()).toBe('1 selected');
    mockThread.list = mockThread.list.filter((m: any) => m.id !== 'm3');
    await act(async () => {
      r.update(screen());
    });
    expect(count()).toBeNull();
  });

  it('keeps every single-message action in ⋮ (pin, info, edit; report for theirs)', async () => {
    await hold('m5');
    await press(button('More options'));
    const labels = () =>
      r.root.findAll(n => n.props.items && Array.isArray(n.props.items) && n.props.visible)[0]?.props.items.map((i: any) => i.label);
    expect(labels()).toEqual(['Select text', 'Pin message', 'Edit', 'Message info']);
    await press(button('Cancel selection'));
    await hold('m4');
    await press(button('More options'));
    expect(labels()).toEqual(['Select text', 'Pin message', 'Report']);
  });

  it("an edit that couldn't be saved keeps the new text in the box, still editing, to retry", async () => {
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockMessenger.edit.mockRejectedValueOnce(new Error('No connection. Check your network.'));
    await hold('m5');
    await press(button('More options'));
    const sheet = r.root.findAll(n => n.props.items && Array.isArray(n.props.items) && n.props.visible)[0];
    await act(async () => sheet.props.items.find((i: any) => i.label === 'Edit').onPress());
    const composer = () => r.root.findAll(n => typeof n.props.onSend === 'function' && 'editing' in n.props)[0];
    expect(composer().props.editing.id).toBe('m5');
    await act(async () => composer().props.onSend('Recent two, fixed', {users: [], all: false}));
    expect(Alert.alert).toHaveBeenCalledWith('Messenger', 'No connection. Check your network.');
    expect(composer().props.editing).toEqual(expect.objectContaining({id: 'm5', body: 'Recent two, fixed'}));
    // Sending the same text again tries the edit again.
    await act(async () => composer().props.onSend('Recent two, fixed', {users: [], all: false}));
    expect(mockMessenger.edit).toHaveBeenCalledTimes(2);
    expect(composer().props.editing).toBeNull();
  });
});
