import {AppState, Platform} from 'react-native';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {relay} from './api';
import {currentSession, loadSavedSession, onBeforeSignOut, sessionReady} from './session';
import {transient} from './outbox';
import {handleStatusPush} from './autoStatus';
import {markAutoSeen} from './autoSeen';
import {t} from './i18n';
import type {StaffStatus} from './staffStatus';

// The automatic status's notices (apps/ceopanel/lib/messenger/staff-status-auto.ts):
// "You left the office: Break out" and the like, with buttons that answer the panel
// straight from the notification. The panel decides every status; the phone only passes
// on the employee's answer.
export const STATUS_CHANNEL = 'status';
export const STATUS_AUTO = 'status-auto';
export const STATUS_LUNCH = 'status-lunch';
export const STATUS_BREAK = 'status-break';
export const NOT_RIGHT = 'status-not-right';
export const OK = 'status-ok';
export const YES = 'status-yes';
export const ERRAND = 'status-errand';
const ACTIONS = new Set([NOT_RIGHT, OK, YES, ERRAND]);

// Silent data pushes: they change what the phone tracks, never show anything.
const SILENT = new Set(['status-track', 'status-wake']);

// Every button works from the notification itself: the app never opens for it.
const button = (identifier: string, buttonTitle: string) => ({
  identifier,
  buttonTitle,
  options: {opensAppToForeground: false},
});
export function statusCategories(): Record<string, Notifications.NotificationAction[]> {
  return {
    [STATUS_AUTO]: [button(NOT_RIGHT, t('sa.btn.not.right')), button(OK, t('sa.btn.ok'))],
    [STATUS_LUNCH]: [button(NOT_RIGHT, t('sa.btn.lunch.no')), button(YES, t('sa.btn.lunch.yes'))],
    [STATUS_BREAK]: [button(ERRAND, t('sa.btn.errand')), button(YES, t('sa.btn.break.yes'))],
  };
}

// The quiet channel and the three button sets. Never throws: a missing channel only
// means the notices use Android's default, and push registration must still go on.
export async function setupStatusNotifications(): Promise<void> {
  if (Platform.OS === 'android') {
    try {
      await Notifications.setNotificationChannelAsync(STATUS_CHANNEL, {
        name: t('sa.channel'),
        importance: Notifications.AndroidImportance.LOW,
        sound: null,
        vibrationPattern: null,
        enableVibrate: false,
        showBadge: false,
      });
    } catch {
      /* no notifications on this device */
    }
  }
  let categories: Record<string, Notifications.NotificationAction[]> = {};
  try {
    categories = statusCategories();
  } catch {}
  for (const [id, actions] of Object.entries(categories)) {
    try {
      await Notifications.setNotificationCategoryAsync(id, actions);
    } catch {
      /* the notice still shows, only without buttons */
    }
  }
}

// How a status push shows while the app is open (push.tsx's notification handler):
// the silent ones not at all, the notices without a sound. null: not a status push.
export function statusPresentation(
  data: Record<string, unknown> | undefined | null,
): Notifications.NotificationBehavior | null {
  const type = typeof data?.type === 'string' ? data.type : '';
  if (SILENT.has(type))
    return {shouldShowBanner: false, shouldShowList: false, shouldPlaySound: false, shouldSetBadge: false};
  if (type === 'status-on' || type === STATUS_AUTO)
    return {shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false};
  return null;
}

// The pill listens here: a status answered from a notification (with the panel's new
// status), or a status push that arrived (null: ask the panel again).
const listeners = new Set<(status: StaffStatus | null) => void>();
export function onStatusChanged(listener: (status: StaffStatus | null) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function changed(status: StaffStatus | null) {
  for (const listener of [...listeners]) {
    try {
      listener(status);
    } catch {
      /* one broken listener doesn't stop the rest */
    }
  }
}

// An answer not yet accepted by the panel (no session yet, or offline). Kept on the
// phone and sent when the app is next active.
export type QueuedStatusAction = {
  key: string; // notification id + button, so a tap is sent once
  op: 'status.reject' | 'status.answer';
  batchId: string;
  answer?: 'yes' | 'errand';
  user: string | null; // who tapped; null until the session was read
  at: number;
};
const QUEUE_KEY = 'messenger.statusActions';
const SEEN_KEY = 'messenger.statusActionsSeen';
const SEEN_MAX = 50;
// An answer about yesterday's status is no use to anyone.
const KEEP_MS = 86_400_000;
const RETRY_MS = 30_000;

export function isStatusAction(response: Notifications.NotificationResponse) {
  const data: any = response.notification.request.content.data || {};
  return (
    data.type === STATUS_AUTO &&
    typeof data.batchId === 'string' &&
    !!data.batchId &&
    ACTIONS.has(response.actionIdentifier)
  );
}

// The same tap can come twice: the live listener and getLastNotificationResponse at the
// next start. Remembered across restarts so it never reaches the panel twice.
const seen = new Set<string>();
async function firstTime(key: string) {
  if (seen.has(key)) return false;
  seen.add(key);
  let list: string[] = [];
  try {
    const saved = JSON.parse((await AsyncStorage.getItem(SEEN_KEY)) || '[]');
    if (Array.isArray(saved)) list = saved;
  } catch {}
  if (list.includes(key)) return false;
  await AsyncStorage.setItem(SEEN_KEY, JSON.stringify([...list, key].slice(-SEEN_MAX))).catch(
    () => {},
  );
  return true;
}

// Returns true when the response was a status button (handled here).
export async function handleStatusAction(response: Notifications.NotificationResponse) {
  if (!isStatusAction(response)) return false;
  const {identifier, content} = response.notification.request;
  const data: any = content.data || {};
  const action = response.actionIdentifier;
  const key = `${identifier}:${action}`;
  if (!(await firstTime(key))) return true;
  // Answered here: the pill's card for the same change must not ask again.
  await markAutoSeen(data.batchId).catch(() => {});
  // OK: the automatic change was right, nothing to tell the panel.
  if (action === OK) {
    await dismiss(identifier);
    return true;
  }
  const item: QueuedStatusAction = {
    key,
    op: action === NOT_RIGHT ? 'status.reject' : 'status.answer',
    batchId: data.batchId,
    ...(action === NOT_RIGHT ? {} : {answer: action === ERRAND ? ('errand' as const) : ('yes' as const)}),
    user: currentSession()?.user ?? null,
    at: Date.now(),
  };
  // Saved first, so the answer survives the app being suspended mid-send; the notice
  // goes at once (the answer is taken) rather than after a slow start.
  await saveQueue([...(await loadQueue()).filter(i => i.key !== key), item]);
  await dismiss(identifier);
  await deliver(item);
  return true;
}

const dismiss = (identifier: string) =>
  Promise.resolve()
    .then(() => Notifications.dismissNotificationAsync(identifier))
    .catch(() => {});

const sending = new Set<string>();
// One answer, straight to the panel. Sent or refused: forgotten. No session yet or no
// connection: kept for the next time the app is active.
export async function deliverStatusAction(item: QueuedStatusAction) {
  if (sending.has(item.key)) return;
  sending.add(item.key);
  try {
    if (Date.now() - item.at > KEEP_MS) return await forget(item.key);
    // A button on the lock screen can wake a closed app. An Android background start never mounts
    // the session provider, so read the saved session directly (loadSavedSession); else wait for it.
    const session = (await loadSavedSession()) ?? (await sessionReady(20_000));
    if (!session) return;
    if (item.user && item.user !== session.user) return await forget(item.key);
    try {
      const result = await relay<{status?: StaffStatus}>(
        item.op,
        item.op === 'status.reject'
          ? {batchId: item.batchId}
          : {batchId: item.batchId, answer: item.answer},
      );
      await forget(item.key);
      changed(result?.status ?? null);
    } catch (error: any) {
      if (transient(error)) {
        if (AppState.currentState === 'active')
          setTimeout(() => void deliverStatusAction(item), RETRY_MS);
        return;
      }
      // Refused: a 409 means something newer happened since (the panel already moved
      // on), anything else won't get better by asking again.
      await forget(item.key);
      changed(null);
    }
  } finally {
    sending.delete(item.key);
  }
}
const deliver = deliverStatusAction;

// Every answer still waiting: on start and whenever the app comes to the front.
export async function flushStatusActions() {
  for (const item of await loadQueue()) await deliver(item);
}

async function loadQueue(): Promise<QueuedStatusAction[]> {
  try {
    const list = JSON.parse((await AsyncStorage.getItem(QUEUE_KEY)) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
async function saveQueue(list: QueuedStatusAction[]) {
  await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(list)).catch(() => {});
}
async function forget(key: string) {
  await saveQueue((await loadQueue()).filter(i => i.key !== key));
}

// A status push that reached the running app (a silent one too, on Android and an open
// iPhone): tracking on/off and wake-ups go to autoStatus.ts, and the pill asks again.
export async function handleStatusReceived(
  data: Record<string, unknown> | undefined | null,
) {
  const type = typeof data?.type === 'string' ? data.type : '';
  if (SILENT.has(type) || type === 'status-on') {
    try {
      await handleStatusPush(data);
    } catch {
      /* the next push or check-in tries again */
    }
    changed(null);
  } else if (type === STATUS_AUTO) changed(null);
}

let started = false;
// From the app's first moments (push.tsx), before Messenger has loaded: on an iPhone the
// app may have been started in the background just for this tap.
export function startStatusNotifications() {
  if (started) return;
  started = true;
  try {
    Notifications.addNotificationResponseReceivedListener(r => void handleStatusAction(r));
    const last = Notifications.getLastNotificationResponse();
    if (last) void handleStatusAction(last);
  } catch {
    // No notifications on this device (simulator, tests).
  }
  try {
    Notifications.addNotificationReceivedListener(
      n => void handleStatusReceived(n.request.content.data as any),
    );
  } catch {}
  void flushStatusActions();
  AppState.addEventListener('change', state => {
    if (state === 'active') void flushStatusActions();
  });
  // Signing out on purpose: answers waiting on this phone go too.
  onBeforeSignOut(async wipe => {
    if (wipe) await saveQueue([]);
  });
}
// The same, for a screen that prefers a hook. Starting twice is harmless.
export function useStatusNotificationActions() {
  startStatusNotifications();
}
