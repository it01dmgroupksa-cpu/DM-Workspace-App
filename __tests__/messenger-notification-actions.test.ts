import {beforeEach, describe, expect, it, jest} from '@jest/globals';
import {AppState} from 'react-native';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {relay} from '../src/messenger/api';
import {
  flushReplies,
  handleMessageAction,
  messageActions,
  replyClientId,
  setLiveMessenger,
} from '../src/messenger/notificationActions';

jest.mock('../src/messenger/api', () => ({relay: jest.fn()}));
jest.mock('../src/messenger/session', () => {
  const session = {sid: 's', user: 'sara@dm', signedInAt: 0};
  return {
    currentSession: () => session,
    sessionReady: async () => session,
    sessionKnown: () => true,
    onBeforeSignOut: () => () => {},
  };
});

const relayMock = relay as unknown as jest.Mock<any>;
const presented = Notifications.getPresentedNotificationsAsync as unknown as jest.Mock<any>;
const schedule = Notifications.scheduleNotificationAsync as unknown as jest.Mock<any>;
const dismiss = Notifications.dismissNotificationAsync as unknown as jest.Mock<any>;
const cancel = Notifications.cancelScheduledNotificationAsync as unknown as jest.Mock<any>;

let n = 0;
// A tap on a message notification from "Omar" in chat c1.
function tap(action: string, userText?: string, data: any = {}) {
  n += 1;
  return {
    actionIdentifier: action,
    userText,
    notification: {
      date: Date.now(),
      request: {
        identifier: `push-${n}`,
        content: {
          title: 'Omar',
          body: 'Are you coming?',
          data: {type: 'message', conversationId: 'c1', messageId: 'm1', ...data},
        },
        trigger: null,
      },
    },
  } as any;
}
const queue = async () =>
  JSON.parse((await AsyncStorage.getItem('messenger.notificationReplies')) || '[]');
const notices = () =>
  schedule.mock.calls.map((c: any) => ({id: c[0].identifier, title: c[0].content.title, body: c[0].content.body}));

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  setLiveMessenger(null);
  dismiss.mockResolvedValue(undefined);
  presented.mockResolvedValue([
    {request: {identifier: 'p1', content: {data: {type: 'message', conversationId: 'c1'}}}},
    {request: {identifier: 'p2', content: {data: {type: 'message', conversationId: 'c2'}}}},
  ]);
});

describe('the message notification buttons', () => {
  it('Reply has a text box; it opens the app only on Android, Mark as read never', () => {
    const [ios, iosRead] = messageActions('ios');
    expect(ios).toMatchObject({identifier: 'reply', textInput: {placeholder: 'Message'}});
    expect(ios.options?.opensAppToForeground).toBe(false);
    expect(iosRead).toMatchObject({identifier: 'read', options: {opensAppToForeground: false}});
    const [android, androidRead] = messageActions('android');
    expect(android.options?.opensAppToForeground).toBe(true);
    expect(androidRead.options?.opensAppToForeground).toBe(false);
  });

  it('gives a reply a fixed client id the panel accepts', () => {
    const id = replyClientId('0:1733%ab', 'On my way');
    expect(id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(replyClientId('0:1733%ab', 'On my way')).toBe(id);
    expect(replyClientId('0:1733%ab', 'Late')).not.toBe(id);
  });
});

describe('Reply', () => {
  it('sends straight to the panel, then clears the chat and the timed notice', async () => {
    relayMock.mockResolvedValue({message: {id: 'x'}});
    const response = tap('reply', '  On my way ');
    expect(await handleMessageAction(response)).toBe(true);
    const clientId = replyClientId(response.notification.request.identifier, 'On my way');
    expect(relayMock).toHaveBeenCalledWith('messages.send', {conversationId: 'c1', clientId, body: 'On my way'});
    // A notice is set for a minute later, in case the app is stopped mid-send; sent, it goes.
    expect(schedule.mock.calls[0][0]).toMatchObject({identifier: `reply-${clientId}`, trigger: {seconds: 60}});
    expect(cancel).toHaveBeenCalledWith(`reply-${clientId}`);
    expect(dismiss).toHaveBeenCalledWith('p1');
    expect(dismiss).not.toHaveBeenCalledWith('p2');
    expect(await queue()).toEqual([]);
  });

  it('handles the same tap once', async () => {
    relayMock.mockResolvedValue({message: {id: 'x'}});
    const response = tap('reply', 'Yes');
    await handleMessageAction(response);
    await handleMessageAction(response);
    expect(relayMock).toHaveBeenCalledTimes(1);
  });

  it('a network still waking up: retried at once, and sent', async () => {
    relayMock.mockRejectedValueOnce(Object.assign(new Error('No connection. Check your network.'), {status: 0}));
    relayMock.mockResolvedValue({message: {id: 'x'}});
    await handleMessageAction(tap('reply', 'Back soon'));
    expect(relayMock).toHaveBeenCalledTimes(2);
    expect(relayMock).toHaveBeenLastCalledWith('messages.send', expect.objectContaining({body: 'Back soon'}));
    expect(await queue()).toEqual([]);
  }, 15_000);

  it('with no connection keeps the reply, says so, and sends it on the next start', async () => {
    const offline = Object.assign(new Error('No connection. Check your network.'), {status: 0});
    relayMock
      .mockRejectedValueOnce(offline)
      .mockRejectedValueOnce(offline)
      .mockRejectedValueOnce(offline);
    await handleMessageAction(tap('reply', 'See you at 3'));
    expect(await queue()).toMatchObject([{conversationId: 'c1', body: 'See you at 3', user: 'sara@dm'}]);
    expect(notices().pop()).toMatchObject({title: 'Reply not sent yet'});
    expect(notices().pop()?.body).toContain('See you at 3');
    relayMock.mockResolvedValue({message: {id: 'x'}});
    await flushReplies();
    expect(relayMock).toHaveBeenLastCalledWith('messages.send', expect.objectContaining({body: 'See you at 3'}));
    expect(await queue()).toEqual([]);
  }, 15_000);

  it('refused by the panel: dropped, with a notice that keeps the text', async () => {
    relayMock.mockRejectedValueOnce(Object.assign(new Error('You are not in this chat.'), {status: 403}));
    await handleMessageAction(tap('reply', 'Hello'));
    expect(await queue()).toEqual([]);
    const last = notices().pop();
    expect(last?.title).toBe('Reply not sent');
    expect(last?.body).toContain('You are not in this chat.');
    expect(last?.body).toContain('Hello');
  });

  it('an empty reply sends nothing', async () => {
    await handleMessageAction(tap('reply', '   '));
    expect(relayMock).not.toHaveBeenCalled();
    expect(dismiss).toHaveBeenCalledWith('p1');
  });

  it("goes through the open app's own queue while the app is in front", async () => {
    (AppState as any).currentState = 'active';
    const send = jest.fn(async () => {});
    setLiveMessenger({me: 'sara@dm', state: {ready: true}, send, markChatRead: jest.fn()} as any);
    await handleMessageAction(tap('reply', 'On it'));
    expect(send).toHaveBeenCalledWith('c1', 'On it');
    expect(relayMock).not.toHaveBeenCalled();
    expect(dismiss).toHaveBeenCalledWith('p1');
  });
});

describe('Mark as read', () => {
  it('marks the chat read and clears its notifications', async () => {
    relayMock.mockResolvedValue({readAt: 'now'});
    await handleMessageAction(tap('read'));
    expect(relayMock).toHaveBeenCalledWith('messages.read', {conversationId: 'c1'});
    expect(dismiss).toHaveBeenCalledWith('p1');
  });

  it('uses the open Messenger when there is one', async () => {
    const markChatRead = jest.fn();
    setLiveMessenger({me: 'sara@dm', state: {ready: true}, send: jest.fn(), markChatRead} as any);
    await handleMessageAction(tap('read'));
    expect(markChatRead).toHaveBeenCalledWith('c1');
    expect(relayMock).not.toHaveBeenCalled();
  });

  it('a failed mark leaves the notification', async () => {
    relayMock.mockRejectedValueOnce(Object.assign(new Error('No connection.'), {status: 0}));
    await handleMessageAction(tap('read'));
    expect(dismiss).not.toHaveBeenCalled();
  });
});

it('leaves other taps to the rest of the app', async () => {
  expect(await handleMessageAction(tap(Notifications.DEFAULT_ACTION_IDENTIFIER))).toBe(false);
  expect(await handleMessageAction(tap('call-back', undefined, {type: 'missed-call'}))).toBe(false);
  expect(relayMock).not.toHaveBeenCalled();
});
