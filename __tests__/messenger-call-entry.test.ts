import {beforeEach, describe, expect, it, jest} from '@jest/globals';
import {Linking} from 'react-native';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {callKit} from '../src/messenger/callKit';
import {
  callChat,
  keepActions,
  keepLink,
  resetCallEntry,
  takeCallKitActions,
  takeCallLinks,
} from '../src/messenger/callEntry';
import {intoMessengerFor, startPlace} from '../src/messenger/entry';
import * as navigation from '../src/messenger/navigation';

const ANSWER = 'dmworkspace://call?action=answer&callId=k1&conversationId=c9&video=0&title=Azrah';

beforeEach(async () => {
  jest.restoreAllMocks();
  resetCallEntry();
  (Notifications.getLastNotificationResponse as unknown as jest.Mock<any>).mockReturnValue(null);
  await AsyncStorage.clear();
});

describe('answering a call from outside the app', () => {
  it('reads the chat of an Android call link', () => {
    expect(callChat(ANSWER)).toBe('c9');
    expect(callChat('dmworkspace://call?callId=k1')).toBeNull();
    expect(callChat('https://example.com')).toBeNull();
  });

  it('keeps each link once for Messenger, and names its chat only the first time', () => {
    expect(keepLink(ANSWER)).toBe('c9');
    expect(keepLink(ANSWER)).toBeNull();
    expect(takeCallLinks()).toEqual([ANSWER]);
    expect(takeCallLinks()).toEqual([]);
  });

  it('keeps CallKit actions; only an Answer opens a chat', () => {
    jest.spyOn(callKit, 'pendingActions').mockReturnValue([]);
    expect(
      keepActions([{event: 'DmCallKitEnd', callId: 'k0', conversationId: 'c0', video: false}]),
    ).toBeNull();
    expect(
      keepActions([{event: 'DmCallKitAnswer', callId: 'k1', conversationId: 'c9', video: false}]),
    ).toBe('c9');
    expect(takeCallKitActions().map(a => a.event)).toEqual(['DmCallKitEnd', 'DmCallKitAnswer']);
  });

  it('a cold start from Answer opens Messenger (the call joins there), not the sign-in', async () => {
    jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(ANSWER);
    expect(await startPlace()).toEqual({chat: 'c9'});
    // Messenger's PushBridge then takes the link and joins the call.
    expect(takeCallLinks()).toEqual([ANSWER]);
  });

  it('an iPhone answered on the lock screen opens Messenger too', async () => {
    jest.spyOn(Linking, 'getInitialURL').mockResolvedValue(null);
    jest
      .spyOn(callKit, 'pendingActions')
      .mockReturnValueOnce([{event: 'DmCallKitAnswer', callId: 'k2', conversationId: 'c7', video: true}])
      .mockReturnValue([]);
    expect(await startPlace()).toEqual({chat: 'c7'});
    expect(takeCallKitActions()).toHaveLength(1);
  });

  it('an Answer while the app shows the sign-in goes into Messenger; inside Messenger nothing moves', () => {
    const open = jest.spyOn(navigation, 'openChat').mockReturnValue(true);
    jest.spyOn(navigation.navigationRef, 'isReady').mockReturnValue(true);
    const root = jest.spyOn(navigation.navigationRef, 'getRootState');
    root.mockReturnValue({index: 0, routes: [{name: 'Login'}]} as any);
    intoMessengerFor('c9');
    expect(open).toHaveBeenCalledWith('c9');
    open.mockClear();
    root.mockReturnValue({index: 1, routes: [{name: 'Login'}, {name: 'Messenger'}]} as any);
    intoMessengerFor('c9');
    expect(open).not.toHaveBeenCalled();
  });
});
