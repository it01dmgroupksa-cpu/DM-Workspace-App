import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import {Alert, StyleSheet, Text} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

// The Settings screen (from the chat list's menu): its sections, the text size choice, the
// account with sign out, About, and the problem report link only once that screen exists.
// The jest-expo preset runs as an iPhone: no Android background settings row.

const ME = 'sara@dm.sa';
const mockSignOut = jest.fn();
const mockMessenger: any = {
  me: ME,
  people: new Map([[ME, {user: ME, name: 'Sara Ahmed', designation: 'Accountant'}]]),
  state: {me: null},
  pendingCount: () => 0,
  savedUsage: jest.fn(async () => ({bytes: 2 * 1024 * 1024, chats: 12})),
};
jest.mock('../src/messenger/store', () => ({
  useMessenger: () => ({messenger: mockMessenger, version: 1}),
}));
jest.mock('../src/messenger/session', () => ({
  useChatSession: () => ({signOut: mockSignOut}),
}));
jest.mock('../src/messenger/components/Avatar', () => ({Avatar: () => null}));
jest.mock('expo-application', () => ({nativeApplicationVersion: '1.4', nativeBuildVersion: '5', applicationId: 'app.test'}));
jest.mock('expo-updates', () => ({
  updateId: 'abcdef12-0000-0000-0000-000000000000',
  isEmbeddedLaunch: false,
  runtimeVersion: '2',
  createdAt: null,
  manifest: {},
}));
jest.mock('expo-clipboard', () => ({setStringAsync: jest.fn(async () => true)}));
jest.mock('react-native-blob-util', () => ({
  fs: {
    dirs: {CacheDir: '/cache', DocumentDir: '/docs'},
    lstat: jest.fn(async (path: string) => {
      if (path === '/cache') return [{path: '/cache/a.jpg', size: '1048576', type: 'file'}];
      throw new Error('not found');
    }),
  },
}));

import {SettingsScreen} from '../src/messenger/screens/SettingsScreen';

// The first draw loads the whole screen, slow on a busy machine.
jest.setTimeout(30_000);
import {setTextSize, textSize} from '../src/messenger/textSize';
import {RichText} from '../src/messenger/components/RichText';

const nav = (routeNames: string[] = ['Chats', 'Settings', 'Diagnostics']): any => ({
  navigate: jest.fn(),
  goBack: jest.fn(),
  addListener: jest.fn(() => () => {}),
  getState: () => ({routeNames}),
});
const drawn: ReactTestRenderer[] = [];
async function draw(navigation: any) {
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(<SettingsScreen navigation={navigation} route={{key: 's', name: 'Settings'} as any} />);
  });
  await act(async () => {}); // the storage count
  drawn.push(r);
  return r;
}
const texts = (r: ReactTestRenderer) =>
  r.root.findAllByType(Text).map(n => [n.props.children].flat().join(''));
const press = async (r: ReactTestRenderer, label: string) => {
  // The innermost element with an onPress that shows this text.
  const target = r.root
    .findAll(
      n =>
        typeof n.props.onPress === 'function' &&
        n.findAllByType(Text).some(x => [x.props.children].flat().join('') === label),
    )
    .at(-1);
  if (!target) throw new Error(`No button "${label}"`);
  await act(async () => {
    target.props.onPress();
  });
};

beforeEach(async () => {
  await AsyncStorage.clear();
  await setTextSize('normal');
  mockSignOut.mockClear();
});
afterEach(() => {
  for (const r of drawn.splice(0)) act(() => r.unmount());
  jest.restoreAllMocks();
});

describe('Settings', () => {
  it('shows each section, the account, what is kept on the phone and which update this is', async () => {
    const r = await draw(nav());
    const all = texts(r);
    for (const title of ['Settings', 'Notifications', 'Language', 'Text size', 'Storage', 'Account', 'About', 'Help'])
      expect(all).toContain(title);
    expect(all).toContain('Sara Ahmed');
    expect(all).toContain(`Accountant · ${ME}`);
    expect(all).toContain('2.0 MB');
    expect(all).toContain('12 chats, so they open without waiting');
    expect(all).toContain('1.4 (5)');
    expect(all).toContain('abcdef12');
    // iPhone: no Android background settings.
    expect(all).not.toContain('Background settings');
    // No "Report a problem" screen in this app version: no link.
    expect(all).not.toContain('Report a problem');
  });

  it('changes the chat text size at once and keeps it', async () => {
    const r = await draw(nav());
    await press(r, 'Large');
    expect(textSize()).toBe('large');
    expect(await AsyncStorage.getItem('dm.messenger.textSize')).toBe('large');
  });

  it('signs out of Messenger only after the usual question', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const r = await draw(nav());
    await press(r, 'Sign out of Messenger');
    expect(mockSignOut).not.toHaveBeenCalled();
    const buttons = alert.mock.calls[0][2] as {text: string; style?: string; onPress?: () => void}[];
    buttons.find(b => b.style === 'destructive' || b.text === 'Sign out')!.onPress!();
    expect(mockSignOut).toHaveBeenCalledTimes(1);
  });

  it('opens the call check, and the problem report once that screen is there', async () => {
    const navigation = nav(['Chats', 'Settings', 'Diagnostics', 'ReportProblem']);
    const r = await draw(navigation);
    await press(r, 'Call check');
    expect(navigation.navigate).toHaveBeenCalledWith('Diagnostics');
    await press(r, 'Report a problem');
    expect(navigation.navigate).toHaveBeenCalledWith('ReportProblem');
  });
});

describe('Text size in the chats', () => {
  const sizeOf = (r: ReactTestRenderer) => StyleSheet.flatten(r.root.findAllByType(Text)[0].props.style);
  it('draws message text at the chosen size, and redraws when it changes', async () => {
    let r!: ReactTestRenderer;
    await act(async () => {
      r = create(<RichText text="Hello *there*" names={[]} meNames={[]} />);
    });
    drawn.push(r);
    expect(sizeOf(r)).toMatchObject({fontSize: 15.5, lineHeight: 21});
    await act(async () => {
      await setTextSize('large');
    });
    expect(sizeOf(r)).toMatchObject({fontSize: 18.3, lineHeight: 24.8});
    await act(async () => {
      await setTextSize('small');
    });
    expect(sizeOf(r).fontSize).toBeLessThan(15.5);
  });
});
