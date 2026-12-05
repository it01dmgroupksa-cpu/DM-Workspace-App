import {beforeEach, describe, expect, it, jest} from '@jest/globals';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  FRESH_HOURS,
  chatFromResponse,
  freshPlace,
  messengerStart,
  startPlace,
} from '../src/messenger/entry';
import {navigationReady, navigationRef, openChat} from '../src/messenger/navigation';
import {whyMessengerSignInFailed} from '../src/messenger/session';
import {OtpError, TwoFactorNeeded} from '../src/twoFactor';

const lastResponse = Notifications.getLastNotificationResponse as unknown as jest.Mock<any>;
let n = 0;
const tap = (action: string, data: any = {type: 'message', conversationId: 'c1'}) =>
  ({
    actionIdentifier: action,
    notification: {date: 0, request: {identifier: `t${++n}`, content: {data}, trigger: null}},
  }) as any;
const HOUR = 3_600_000;

beforeEach(async () => {
  jest.restoreAllMocks();
  lastResponse.mockReturnValue(null);
  await AsyncStorage.clear();
});

describe('opening the app from a notification', () => {
  it('a tap opens its chat; Reply opens it only on Android; Mark as read never', () => {
    expect(chatFromResponse(tap(Notifications.DEFAULT_ACTION_IDENTIFIER), 'ios')).toBe('c1');
    expect(chatFromResponse(tap('reply'), 'android')).toBe('c1');
    expect(chatFromResponse(tap('reply'), 'ios')).toBeNull();
    expect(chatFromResponse(tap('read'), 'android')).toBeNull();
    expect(chatFromResponse(tap(Notifications.DEFAULT_ACTION_IDENTIFIER, {type: 'message'}))).toBeNull();
  });

  it('starts in the chat with the sign-in page behind it, and uses a tap once', async () => {
    lastResponse.mockReturnValue(tap(Notifications.DEFAULT_ACTION_IDENTIFIER));
    expect(await startPlace()).toEqual({chat: 'c1'});
    // The screen reopened later (Android keeps the app's code running): not again.
    expect(await startPlace()).toBeNull();
    expect(messengerStart({chat: 'c1'})).toEqual({
      index: 1,
      routes: [
        {name: 'Login'},
        {name: 'Messenger', params: {screen: 'Chat', params: {id: 'c1'}, initial: false}},
      ],
    });
    expect(messengerStart({chat: null}).routes[1]).toEqual({name: 'Messenger', params: undefined});
  });
});

describe('coming back to Messenger', () => {
  it(`counts as coming back for ${FRESH_HOURS} hours`, () => {
    const now = Date.parse('2026-12-05T10:00:00Z');
    expect(freshPlace({chat: 'c9', at: now - HOUR}, now)).toEqual({chat: 'c9'});
    expect(freshPlace({chat: null, at: now - 2 * HOUR}, now)).toEqual({chat: null});
    expect(freshPlace({chat: 'c9', at: now - FRESH_HOURS * HOUR - 1}, now)).toBeNull();
    expect(freshPlace({chat: 'c9', at: now + HOUR}, now)).toBeNull(); // clock turned back
    expect(freshPlace(null, now)).toBeNull();
  });

  it('starts where the employee left Messenger, or at the sign-in page', async () => {
    expect(await startPlace()).toBeNull();
    await AsyncStorage.setItem('messenger.lastPlace', JSON.stringify({chat: 'c9', at: Date.now() - HOUR}));
    expect(await startPlace()).toEqual({chat: 'c9'});
    await AsyncStorage.setItem('messenger.lastPlace', JSON.stringify({chat: 'c9', at: Date.now() - 5 * HOUR}));
    expect(await startPlace()).toBeNull();
  });
});

it('a chat asked for during the start opens once the navigation is ready', () => {
  const ready = jest.spyOn(navigationRef, 'isReady').mockReturnValue(false);
  expect(openChat('c5')).toBe(false);
  ready.mockReturnValue(true);
  jest.spyOn(navigationRef, 'getRootState').mockReturnValue({routeNames: ['Login', 'Messenger']} as any);
  const navigate = jest.spyOn(navigationRef, 'navigate').mockImplementation(() => {});
  navigationReady();
  expect(navigate).toHaveBeenCalledWith('Messenger', {screen: 'Chat', params: {id: 'c5', focus: undefined}, initial: false});
  navigationReady(); // nothing left
  expect(navigate).toHaveBeenCalledTimes(1);
});

it('says in plain words why the app could not sign Messenger in', () => {
  expect(whyMessengerSignInFailed(new TwoFactorNeeded({tmpId: 't'} as any))).toBe('It needs your authenticator code.');
  expect(whyMessengerSignInFailed(new OtpError('wrong'))).toBe("The authenticator code didn't work for it.");
  expect(whyMessengerSignInFailed(Object.assign(new Error('No connection. Check your network.'), {status: 0}))).toBe('No connection.');
  expect(
    whyMessengerSignInFailed(new Error("Messenger isn't turned on for your account. Ask HR to allow the chat module.")),
  ).toMatch(/no chat access/);
  expect(whyMessengerSignInFailed(new Error('ERP is down'))).toBe('ERP is down');
});
