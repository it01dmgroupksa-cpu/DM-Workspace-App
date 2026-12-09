import {AppState, Platform} from 'react-native';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {relay} from './api';
import {
  currentSession,
  onBeforeSignOut,
  sessionKnown,
  sessionReady,
} from './session';
import {dismissChatNotifications} from './notify';
import {transient} from './outbox';
import type {Messenger} from './store';
import {appName} from '../appName';
import {t} from './i18n';
import {clampMessage} from './length';

// Reply and Mark as read on a message notification, like WhatsApp. The panel tags every
// message push with the "message" category (apps/ceopanel/lib/messenger/push.ts).
//
// How a tap arrives (expo-notifications 57, no expo-task-manager in this build):
// - iPhone: both buttons work without opening the app. iOS starts or wakes the app in the
//   background and hands it the tap; the reply is sent from there.
// - Android: the app's code can only run while the app is running. Mark as read works
//   while it runs in the background; for a closed app the tap waits until the app is
//   next opened (if Android still holds it). Reply opens the app into the chat and sends
//   from there, so a typed reply is never stranded in a closed app. Background replies
//   for a closed Android app need expo-task-manager (a native module, next store build).
// - Android from versionCode 4 ("1.3"): while the app is not on screen, the app's native code shows
//   each chat as a conversation notification (android/.../ChatNotifications.kt) whose Reply
//   and Mark as read go straight to the panel with signed links from the push, app closed
//   or not. These buttons then only serve pushes Expo shows (the app open, older panels).
export const MESSAGE_CATEGORY = 'message';
export const REPLY = 'reply';
export const MARK_READ = 'read';

export function messageActions(
  os: string = Platform.OS,
): Notifications.NotificationAction[] {
  return [
    {
      identifier: REPLY,
      buttonTitle: t('notif.reply'),
      textInput: {submitButtonTitle: t('send'), placeholder: t('notif.message')},
      options: {opensAppToForeground: os === 'android'},
    },
    {
      identifier: MARK_READ,
      buttonTitle: t('notif.mark.read'),
      options: {opensAppToForeground: false},
    },
  ];
}

// A reply not yet accepted by the panel. Kept on the phone until it is, so an app that
// is suspended or closed mid-send sends it on its next start.
export type QueuedReply = {
  clientId: string;
  conversationId: string;
  body: string;
  chat: string; // the notification's title, for the "not sent" notice
  user: string | null; // who wrote it; null until the session was read
  at: number;
};
const QUEUE_KEY = 'messenger.notificationReplies';
// If the app is suspended before the reply is sent, this notice still appears (the
// phone shows it, not the app), so a reply never disappears without a word.
const WAIT_SECONDS = 60;
// After a week a queued reply is stale: it is dropped, with a notice.
const KEEP_MS = 7 * 86_400_000;
const RETRY_MS = 30_000;

// The open Messenger (PushBridge sets it): its own outgoing queue takes a reply while
// the app is in front.
let live: Pick<Messenger, 'me' | 'state' | 'send' | 'markChatRead'> | null = null;
export function setLiveMessenger(messenger: typeof live) {
  live = messenger;
}

// The same reply to the same notification always gets the same client id, so a tap
// delivered twice (or a retry after a lost answer) never sends it twice.
function hash(text: string, seed: number) {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(36).padStart(7, '0');
}
export const replyClientId = (notificationId: string, body: string) =>
  `nr${hash(`${notificationId}\n${body}`, 2166136261)}${hash(
    `${body}\n${notificationId}`,
    5381,
  )}`;

export function isMessageAction(response: Notifications.NotificationResponse) {
  const data: any = response.notification.request.content.data || {};
  return (
    data.type === 'message' &&
    typeof data.conversationId === 'string' &&
    (response.actionIdentifier === REPLY ||
      response.actionIdentifier === MARK_READ)
  );
}

const seen = new Set<string>();
// Returns true when the response was a Reply or Mark as read (handled here).
export async function handleMessageAction(
  response: Notifications.NotificationResponse,
) {
  if (!isMessageAction(response)) return false;
  const {identifier, content} = response.notification.request;
  const data: any = content.data || {};
  const key = `${identifier}:${response.actionIdentifier}:${
    response.userText ?? ''
  }`;
  if (seen.has(key)) return true;
  seen.add(key);
  if (response.actionIdentifier === MARK_READ)
    await markRead(data.conversationId);
  else
    await reply(
      data.conversationId,
      response.userText || '',
      identifier,
      content.title || t('the.chat'),
    );
  return true;
}

async function markRead(conversationId: string) {
  const m = usable();
  if (m) {
    m.markChatRead(conversationId);
    return dismissChatNotifications(conversationId);
  }
  if (!(await sessionReady())) return;
  try {
    await relay('messages.read', {conversationId});
    await dismissChatNotifications(conversationId);
  } catch {
    // The notification stays, and the chat stays unread: nothing is lost.
  }
}

async function reply(
  conversationId: string,
  text: string,
  notificationId: string,
  chat: string,
) {
  const body = text.trim();
  // Nothing typed: nothing to send (Android's reply box stops spinning).
  if (!body) return dismissChatNotifications(conversationId);
  const m = usable();
  if (m && AppState.currentState === 'active') {
    // The app is in front: the chat's own queue sends it, keeps it across restarts and
    // shows it in the chat at once.
    try {
      await m.send(conversationId, body);
    } catch (error: any) {
      return notify(
        `reply-${replyClientId(notificationId, body)}`,
        conversationId,
        t('reply.not.sent'),
        `${t('reply.to.reason', {chat, reason: error?.message || t('reply.could.not')})}\n“${short(body)}”`,
      );
    }
    return dismissChatNotifications(conversationId);
  }
  const item: QueuedReply = {
    clientId: replyClientId(notificationId, body),
    conversationId,
    body,
    chat,
    user: currentSession()?.user ?? null,
    at: Date.now(),
  };
  await saveQueue([...(await loadQueue()).filter(i => i.clientId !== item.clientId), item]);
  await waitNotice(item);
  await deliver(item);
}

const sending = new Set<string>();
// One queued reply, straight to the panel. Sent: forgotten, its notices go. Refused:
// forgotten, with a notice holding the text. No connection: kept for the next start.
export async function deliver(item: QueuedReply) {
  if (sending.has(item.clientId)) return;
  sending.add(item.clientId);
  try {
    // A reply from the lock screen can wake a closed app: reading the session from the
    // Keychain may take a while then, so it gets longer than usual.
    const session = await sessionReady(20_000);
    // Still starting after all this time: it stays queued (the timed notice says so).
    if (!session && !sessionKnown()) return;
    if (!session)
      return await fail(item, t('reply.signed.out'));
    if (item.user && item.user !== session.user)
      return await fail(item, t('reply.someone.else'));
    if (Date.now() - item.at > KEEP_MS)
      return await fail(item, t('reply.too.long'));
    // The network may still be waking up with the app: two quick retries (the same
    // clientId, so the panel never gets it twice) before saying it isn't sent yet.
    const send = () =>
      relay('messages.send', {
        conversationId: item.conversationId,
        clientId: item.clientId,
        body: item.body,
      });
    try {
      try {
        await send();
      } catch (first: any) {
        if (!transient(first)) throw first;
        await new Promise(resolve => setTimeout(resolve, 2000));
        try {
          await send();
        } catch (second: any) {
          if (!transient(second)) throw second;
          await new Promise(resolve => setTimeout(resolve, 5000));
          await send();
        }
      }
    } catch (error: any) {
      if (transient(error)) {
        // Replace the timed notice with one that says so now.
        await clearNotice(item.clientId);
        await notify(
          `reply-${item.clientId}`,
          item.conversationId,
          t('reply.not.sent.yet'),
          `${t('reply.no.connection', {chat: item.chat, app: appName()})}\n“${short(item.body)}”`,
        );
        // The app is open (Android's Reply opens it): try again by itself.
        if (AppState.currentState === 'active')
          setTimeout(() => void deliver(item), RETRY_MS);
        return;
      }
      return await fail(item, error?.message || t('reply.could.not.dot'));
    }
    await forget(item.clientId);
    await clearNotice(item.clientId);
    await dismissChatNotifications(item.conversationId);
  } finally {
    sending.delete(item.clientId);
  }
}

async function fail(item: QueuedReply, reason: string) {
  await forget(item.clientId);
  await clearNotice(item.clientId);
  await notify(
    `reply-${item.clientId}`,
    item.conversationId,
    t('reply.not.sent'),
    `${t('reply.to.reason', {chat: item.chat, reason})}\n“${short(item.body)}”`,
  );
}

// Every reply still waiting: on start and whenever the app comes to the front.
export async function flushReplies() {
  for (const item of await loadQueue()) await deliver(item);
}

// Never ends inside an emoji (half of one shows as "?").
const short = (text: string) =>
  text.length > 200 ? `${clampMessage(text, 200).text}…` : text;

// Messenger running and loaded for the employee whose session this is.
function usable() {
  const m = live;
  return m && m.state.ready && m.me === currentSession()?.user ? m : null;
}

async function loadQueue(): Promise<QueuedReply[]> {
  try {
    const list = JSON.parse((await AsyncStorage.getItem(QUEUE_KEY)) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
async function saveQueue(list: QueuedReply[]) {
  await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(list)).catch(() => {});
}
async function forget(clientId: string) {
  await saveQueue((await loadQueue()).filter(i => i.clientId !== clientId));
}

const noticeData = (conversationId: string) => ({
  type: 'reply-notice',
  conversationId,
});
// Shown by the phone in WAIT_SECONDS unless the reply is sent first.
async function waitNotice(item: QueuedReply) {
  await Notifications.scheduleNotificationAsync({
    identifier: `reply-${item.clientId}`,
    content: {
      title: t('reply.not.sent.yet'),
      body: `${t('reply.open.to.send', {chat: item.chat, app: appName()})}\n“${short(item.body)}”`,
      data: noticeData(item.conversationId),
      sound: 'default',
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
      seconds: WAIT_SECONDS,
      channelId: 'messages',
    },
  }).catch(() => {});
}
async function notify(
  identifier: string,
  conversationId: string,
  title: string,
  body: string,
) {
  await Notifications.scheduleNotificationAsync({
    identifier,
    content: {title, body, data: noticeData(conversationId), sound: 'default'},
    trigger: Platform.OS === 'android' ? {channelId: 'messages'} : null,
  }).catch(() => {});
}
async function clearNotice(clientId: string) {
  const id = `reply-${clientId}`;
  try {
    await Notifications.cancelScheduledNotificationAsync(id);
    await Notifications.dismissNotificationAsync(id);
  } catch {
    /* already gone */
  }
}

let started = false;
// From the app's first moments (push.tsx), before Messenger has loaded: on an iPhone
// the app may have been started in the background just for this tap.
export function startNotificationActions() {
  if (started) return;
  started = true;
  try {
    Notifications.addNotificationResponseReceivedListener(
      r => void handleMessageAction(r),
    );
    const last = Notifications.getLastNotificationResponse();
    if (last) void handleMessageAction(last);
  } catch {
    // No notifications on this device (simulator, tests).
  }
  void flushReplies();
  AppState.addEventListener('change', state => {
    if (state === 'active') void flushReplies();
  });
  // Signing out on purpose: replies waiting on this phone go with the chats.
  onBeforeSignOut(async wipe => {
    if (!wipe) return;
    for (const item of await loadQueue()) await clearNotice(item.clientId);
    await saveQueue([]);
  });
}
