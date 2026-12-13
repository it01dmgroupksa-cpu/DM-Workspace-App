import 'react-native';
import React from 'react';
import {afterEach, beforeEach, expect, it, jest} from '@jest/globals';
import renderer, {act} from 'react-test-renderer';
import * as SecureStore from 'expo-secure-store';

jest.mock('@react-navigation/native', () => {
  const ReactLib = require('react');
  return {useFocusEffect: (fn: () => any) => ReactLib.useEffect(fn, [fn])};
});
jest.mock('react-native-safe-area-context', () => ({SafeAreaView: require('react-native').View}));
jest.mock('../src/biometric', () => ({
  biometricUser: jest.fn(async () => null),
  loadCredentials: jest.fn(async () => null),
  useBiometric: () => ({label: null, user: null, refresh: jest.fn()}),
}));
jest.mock('../src/mail/mailFiles', () => ({openMailFile: jest.fn(async () => undefined)}));
jest.mock('../src/mail/mailBadge', () => ({setMailBadge: jest.fn()}));
// A contact card's Chat: Messenger's store and navigation (signed in here, with a direct chat to open).
const mockOpenDirect = jest.fn(async (user: string) => `direct:${user}`);
jest.mock('../src/messenger/store', () => ({useMaybeMessenger: () => ({openDirect: mockOpenDirect})}));
jest.mock('../src/messenger/navigation', () => ({openChat: jest.fn(() => true)}));

import MailScreen from '../src/mail/MailScreen';
import {openMailFile} from '../src/mail/mailFiles';
import {setMailBadge} from '../src/mail/mailBadge';
import {resetMailWarmth, warmMailSession} from '../src/mail/mailAuth';

const store: Map<string, string> = (SecureStore as any).__store;
const NOW = Date.now();
let whoami: (sid: string) => {status: number; body: any};

beforeEach(() => {
  store.clear();
  resetMailWarmth();
  whoami = sid => (sid === 'good' ? {status: 200, body: {message: 'sara@dmgroupksa.com'}} : {status: 403, body: {}});
  (global as any).fetch = jest.fn(async (_url: any, init: any) => {
    const {status, body} = whoami(JSON.parse(init.body).sid);
    return {status, json: async () => body, headers: {get: () => null}};
  });
});

const mounted: renderer.ReactTestRenderer[] = [];
afterEach(async () => {
  await act(async () => {
    mounted.splice(0).forEach(t => t.unmount());
  });
});

async function mount(params: any = {}) {
  const navigation = {goBack: jest.fn(), setParams: jest.fn()};
  let tree: renderer.ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(<MailScreen navigation={navigation} route={{params}} />);
  });
  // The screen's start (keychain, the check) takes several turns of the event loop.
  for (let i = 0; i < 30; i++)
    await act(async () => {
      await new Promise(r => setTimeout(r, 0));
    });
  mounted.push(tree!);
  return {tree: tree!, navigation};
}
const webOf = (tree: renderer.ReactTestRenderer) => tree.root.findAll(n => n.props.mixedContentMode === 'never')[0];
const texts = (tree: renderer.ReactTestRenderer) =>
  tree.root.findAll(n => typeof n.props.children === 'string').map(n => n.props.children).join(' | ');

it('with no Mail session it asks for the password, once, saying for how long Mail stays signed in', async () => {
  const {tree} = await mount();
  expect(webOf(tree)).toBeUndefined();
  expect(texts(tree)).toContain('stays signed in for 30 days');
});

it('a session checked a moment ago (at app start, or on the way back) opens /mail without asking ERP again', async () => {
  store.set('mail.session', JSON.stringify({sid: 'good', user: 'sara@dmgroupksa.com', signedInAt: NOW - 86_400_000}));
  await warmMailSession();
  const fetches = () => ((global as any).fetch as jest.Mock).mock.calls.length;
  expect(fetches()).toBe(1);
  const {tree} = await mount();
  expect(webOf(tree).props.source).toEqual({uri: 'https://dmgroup.frappe.cloud/mail'});
  expect(fetches()).toBe(1);
});

it('a month-old session is forgotten and the form says why', async () => {
  store.set('mail.session', JSON.stringify({sid: 'good', user: 'sara@dmgroupksa.com', signedInAt: NOW - 31 * 86_400_000}));
  const {tree} = await mount();
  expect(texts(tree)).toContain('every 30 days');
  expect(store.has('mail.session')).toBe(false);
});

it('a live session opens /mail with the cookies; a notification link opens its message; the page drives the badge, files and Back', async () => {
  store.set('mail.session', JSON.stringify({sid: 'good', user: 'sara@dmgroupksa.com', signedInAt: NOW - 86_400_000}));
  const link = 'https://dmgroup.frappe.cloud/mail#open=acc/INBOX/9';
  const {tree, navigation} = await mount({link});
  const web = webOf(tree);
  expect(web.props.source).toEqual({uri: link});
  expect(web.props.sharedCookiesEnabled).toBe(true);
  // the check primed the cookie store
  expect(((global as any).fetch as jest.Mock).mock.calls.some((c: any) => c[1].credentials === 'include')).toBe(true);
  // navigation rules
  expect(web.props.onShouldStartLoadWithRequest({url: 'https://dmgroup.frappe.cloud/mail', isTopFrame: true})).toBe(true);
  expect(web.props.onShouldStartLoadWithRequest({url: 'javascript:alert(1)', isTopFrame: true})).toBe(false);
  expect(web.props.onShouldStartLoadWithRequest({url: 'https://panel.durar.ai/api/mail/v1/parts?t=1', isTopFrame: true})).toBe(false);
  expect(openMailFile).toHaveBeenCalled();
  // messages
  await act(async () => {
    web.props.onMessage({nativeEvent: {data: JSON.stringify({type: 'durar-mail-unread', count: 4})}});
  });
  expect(setMailBadge).toHaveBeenCalledWith(4);
  // a contact card's Chat opens that person's direct chat in Messenger
  await act(async () => {
    web.props.onMessage({nativeEvent: {data: JSON.stringify({type: 'durar-mail-chat', user: 'omar@dmgroupksa.com', call: 'voice'})}});
  });
  expect(mockOpenDirect).toHaveBeenCalledWith('omar@dmgroupksa.com');
  expect(require('../src/messenger/navigation').openChat).toHaveBeenCalledWith('direct:omar@dmgroupksa.com');
  await act(async () => {
    web.props.onMessage({nativeEvent: {data: JSON.stringify({type: 'durar-mail-close'})}});
  });
  expect(navigation.goBack).toHaveBeenCalled();
});

it('a session ERP ended (and no Face ID) asks again', async () => {
  store.set('mail.session', JSON.stringify({sid: 'dead', user: 'sara@dmgroupksa.com', signedInAt: NOW - 86_400_000}));
  const {tree} = await mount();
  expect(webOf(tree)).toBeUndefined();
  expect(texts(tree)).toContain('sign-in ended');
});
