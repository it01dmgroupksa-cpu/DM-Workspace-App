import {afterAll, afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create} from 'react-test-renderer';
import {Text} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

// The relay is the only way out of the phone; each test decides how it answers.
const mockRelay = jest.fn<(op: string, data?: any) => Promise<any>>();
jest.mock('../src/messenger/api', () => {
  const withStatus = (message: string, status: number) =>
    Object.assign(new Error(message), {status});
  return {
    relay: (op: string, data?: any) => mockRelay(op, data),
    uploadFile: jest.fn(),
    cancelRemoteUpload: jest.fn(),
    withStatus,
  };
});

import {
  commandQuery,
  commandsForChat,
  commandsFrom,
  FALLBACK_COMMANDS,
  isCommandText,
  matchCommands,
  type AssistantCommand,
} from '../src/messenger/assistantCommands';
import {CommandSuggestions} from '../src/messenger/components/CommandSuggestions';
import {createMessenger} from '../src/messenger/store';
import {setLanguageForTests, t} from '../src/messenger/i18n';
import {preview} from '../src/messenger/format';
import type {Conversation} from '../src/messenger/types';

const LIST: AssistantCommand[] = [
  {command: '/help', en: 'The commands you can use here', ar: 'الأوامر التي يمكنك استخدامها هنا', who: 'everyone'},
  {command: '/status', en: 'Is everything working?', ar: 'هل كل شيء يعمل؟', who: 'everyone'},
  {command: '/pending', en: 'Approvals waiting for you', ar: 'الموافقات التي تنتظرك', who: 'everyone'},
  {command: '/me', en: 'Who you are signed in as', ar: 'الحساب الذي سجّلت الدخول به', who: 'everyone'},
];

afterAll(() => setLanguageForTests('en'));

describe('the command list', () => {
  it("takes the panel's list, checked, and falls back to a small one", () => {
    expect(commandsFrom(LIST)).toEqual(LIST);
    expect(commandsFrom(undefined)).toBe(FALLBACK_COMMANDS);
    expect(commandsFrom([])).toBe(FALLBACK_COMMANDS);
    expect(commandsFrom('nope')).toBe(FALLBACK_COMMANDS);
    // Bad entries are dropped: no slash, spaces, missing words.
    expect(
      commandsFrom([
        {command: 'status', en: 'x', ar: 'x'},
        {command: '/two words', en: 'x', ar: 'x'},
        {command: '/ok', en: 'Fine'},
        null,
        {command: '/me', en: 'Me', ar: 'أنا'},
      ]),
    ).toEqual([{command: '/me', en: 'Me', ar: 'أنا'}]);
  });

  it("keeps the CEO agent's commands to the agent's chat", () => {
    const list = [...LIST, {command: '/brief', en: 'x', ar: 'x', who: 'agent'}];
    expect(commandsForChat(list, false).map(c => c.command)).not.toContain('/brief');
    expect(commandsForChat(list, true).map(c => c.command)).toContain('/brief');
  });

  it('suggests while a single "/word" is typed, and stops once a whole command is there', () => {
    expect(commandQuery('/')).toBe('');
    expect(commandQuery(' /St')).toBe('st');
    expect(commandQuery('/status ')).toBeNull();
    expect(commandQuery('hello /status')).toBeNull();
    expect(matchCommands(LIST, '/').map(c => c.command)).toEqual(['/help', '/status', '/pending', '/me']);
    expect(matchCommands(LIST, '/p').map(c => c.command)).toEqual(['/pending']);
    expect(matchCommands(LIST, '/PE').map(c => c.command)).toEqual(['/pending']);
    expect(matchCommands(LIST, '/status')).toEqual([]);
    expect(matchCommands(LIST, '/x')).toEqual([]);
    expect(matchCommands(LIST, 'hello')).toEqual([]);
  });

  it('knows a command message', () => {
    expect(isCommandText('/status')).toBe(true);
    expect(isCommandText('  /me')).toBe(true);
    expect(isCommandText('/')).toBe(false);
    expect(isCommandText('status')).toBe(false);
  });
});

describe('the suggestion list', () => {
  const texts = (view: ReturnType<typeof create>) =>
    view.root
      .findAllByType(Text)
      .map(t => [].concat(t.props.children).join(''))
      .filter(s => /[A-Za-z\u0600-\u06FF]/.test(s)); // not the icon's glyph

  it('shows the matching commands and puts the tapped one in the box', async () => {
    setLanguageForTests('en');
    const onPick = jest.fn();
    let view!: ReturnType<typeof create>;
    await act(async () => {
      view = create(<CommandSuggestions commands={LIST} text="/s" onPick={onPick} />);
    });
    expect(texts(view)).toEqual(['/status', 'Is everything working?']);
    const row = view.root.find(p => p.props.accessibilityLabel === 'Use /status: Is everything working?' && typeof p.props.onPress === 'function');
    await act(async () => row.props.onPress());
    expect(onPick).toHaveBeenCalledWith(LIST[1]);
  });

  it('describes them in Arabic, and shows nothing for ordinary text', async () => {
    setLanguageForTests('ar');
    let view!: ReturnType<typeof create>;
    await act(async () => {
      view = create(<CommandSuggestions commands={LIST} text="/m" onPick={jest.fn()} />);
    });
    expect(texts(view)).toEqual(['/me', 'الحساب الذي سجّلت الدخول به']);
    await act(async () => {
      view.update(<CommandSuggestions commands={LIST} text="hello" onPick={jest.fn()} />);
    });
    expect(view.toJSON()).toBeNull();
    setLanguageForTests('en');
  });

  it("the chat's subtitle keeps /help's slash on the left in Arabic", () => {
    setLanguageForTests('ar');
    // A left-to-right mark right before the slash, as in the panel's Arabic answers.
    expect(t('assistant.status')).toContain('\u200E/help');
    setLanguageForTests('en');
    expect(t('assistant.status')).toBe('Type /help to see what it can tell you');
  });

  it('an empty Durar Assistant chat in the chat list says to type /help', () => {
    // The panel opens this chat for everyone, with nothing in it yet.
    const empty = (over: Partial<Conversation>): Conversation => ({
      id: 'c1',
      kind: 'direct',
      title: '',
      peer: 'durar-assistant',
      role: 'member',
      pinned: false,
      archived: false,
      unread: 0,
      memberCount: 2,
      createdAt: '2026-12-18T00:00:00.000Z',
      ...over,
    });
    const people = new Map();
    expect(preview(empty({}), 'sara@dm.sa', people)).toBe('Type /help to see what it can tell you');
    // Another empty direct chat stays blank; once the assistant wrote, its message shows.
    expect(preview(empty({peer: 'ali@dm.sa'}), 'sara@dm.sa', people)).toBe('');
    expect(
      preview(
        empty({last: {id: 'm', sender: 'durar-assistant', kind: 'text', body: 'Reminder', at: '2026-12-18T01:00:00.000Z'}}),
        'sara@dm.sa',
        people,
      ),
    ).toBe('Reminder');
  });
});

describe('sending a command', () => {
  const ME = 'sara@dm.sa';
  const chat = (id: string, peer: string) => ({
    id,
    kind: 'direct',
    title: '',
    peer,
    role: 'member',
    pinned: false,
    archived: false,
    unread: 0,
    memberCount: 2,
    createdAt: '2026-11-01T00:00:00.000Z',
  });
  let commands: unknown;
  const sends: any[] = [];
  async function serve(op: string, data?: any): Promise<any> {
    if (op === 'bootstrap')
      return {
        me: {user: ME, name: 'Sara'},
        limits: {},
        conversations: [chat('a1', 'durar-assistant'), chat('c1', 'omar@dm.sa')],
        calls: [],
        ...(commands === undefined ? {} : {assistantCommands: commands}),
      };
    if (op === 'messages.send') {
      sends.push(data);
      return {
        message: {
          id: `m${sends.length}`,
          clientId: data.clientId,
          conversationId: data.conversationId,
          sender: ME,
          kind: 'text',
          body: data.body,
          createdAt: new Date().toISOString(),
          reactions: [],
        },
      };
    }
    throw Object.assign(new Error('No connection.'), {status: 0});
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

  beforeEach(async () => {
    jest.useFakeTimers({doNotFake: ['nextTick', 'setImmediate']});
    await AsyncStorage.clear();
    sends.length = 0;
    commands = LIST;
    mockRelay.mockReset();
    mockRelay.mockImplementation(serve);
  });
  afterEach(() => {
    jest.useRealTimers();
    setLanguageForTests('en');
  });

  it("keeps the panel's list, or the small one from an older panel", async () => {
    expect((await open()).state.limits.assistantCommands).toEqual(LIST);
    commands = undefined;
    expect((await open()).state.limits.assistantCommands).toBe(FALLBACK_COMMANDS);
  });

  it("sends the phone's language with a command to the assistant, and only then", async () => {
    setLanguageForTests('ar');
    const m = await open();
    await m.send('a1', '/status');
    await m.send('a1', 'hello');
    await m.send('c1', '/status');
    await flush();
    expect(sends.map(s => [s.conversationId, s.body, s.lang])).toEqual([
      ['a1', '/status', 'ar'],
      ['a1', 'hello', undefined],
      ['c1', '/status', undefined],
    ]);
  });
});
