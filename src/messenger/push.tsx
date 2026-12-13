import {useEffect, useRef} from 'react';
import {Alert, AppState, Linking, Platform} from 'react-native';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {relay} from './api';
import {EXPO_PROJECT_ID} from './config';
import {useCalls} from './calls';
import {openChat} from './navigation';
import {
  dismissCallNotifications,
  dismissChatNotifications,
  dismissReadChats,
  seedInbox,
  seedPush,
  seedTray,
  settleInbox,
} from './notify';
import {
  MESSAGE_CATEGORY,
  REPLY,
  isMessageAction,
  messageActions,
  setLiveMessenger,
  startNotificationActions,
} from './notificationActions';
import {nativeCalls} from './nativeCalls';
import {callKit, type CallKitAction} from './callKit';
import {takeCallKitActions, takeCallLinks} from './callEntry';
import {thisDevice} from './device';
import {updateInfo} from './appUpdate';
import {installedApp, versionLabel} from './appInstaller';
import {onNativeHangUp} from './nativeCalls';
import {DeviceEventEmitter} from 'react-native';
import {onBeforeSignOut} from './session';
import {reportEvent, setReportUser} from './telemetry';
import {totalUnread, useMessenger, type Messenger} from './store';
import type {Call} from './types';
import {appName} from '../appName';
import {t} from './i18n';

const TOKEN_KEY = 'messenger.pushToken';
const BATTERY_KEY = 'messenger.askedBattery';
const VOIP_KEY = 'messenger.voipToken';
const FCM_KEY = 'messenger.fcmToken';
let messengerRef: Messenger | null = null;
const handled = new Set<string>();

// While the app is open, the live stream already shows everything, so a push only
// appears for a chat other than the one on screen, and never for a call (the call
// screen rings instead).
Notifications.setNotificationHandler({
  handleNotification: async n => {
    const data: any = n.request.content.data || {};
    // "Reply not sent" always shows, even in the open app.
    if (data.type === 'reply-notice')
      return {
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: false,
      };
    // The panel's silent app-icon count (read on another device): nothing to show. The
    // open app keeps the icon right itself (setBadge below).
    if (data.type === 'badge')
      return {
        shouldShowBanner: false,
        shouldShowList: false,
        shouldPlaySound: false,
        shouldSetBadge: false,
      };
    // Nothing from someone this employee blocked (their direct chat, or a sender the
    // push names).
    const c = messengerRef?.convs.get(data.conversationId);
    const fromBlocked =
      (c?.kind === 'direct' && !!messengerRef?.isBlocked(c.peer)) ||
      !!messengerRef?.isBlocked(data.sender);
    const looking =
      fromBlocked ||
      (AppState.currentState === 'active' &&
        (data.type === 'call' ||
          messengerRef?.state.active === data.conversationId));
    // The app icon's number: while the app is open it comes from the app's own unread count
    // (setBadge below), never from the push. The push's count was taken before this phone
    // read the message on screen, so applying it would flick the number up and back down.
    return {
      shouldShowBanner: !looking,
      shouldShowList: !looking,
      shouldPlaySound: !looking,
      shouldSetBadge: false,
    };
  },
});

// The number on the app icon: the Chats tab's unread count (chats not muted or archived).
// Set whenever it changes and when the app leaves the screen; while the app is closed the
// panel's message pushes carry it (iPhone; an Android launcher shows what it supports).
let badgeShown: number | null = null;
function setBadge(count: number) {
  const n = Math.max(0, Math.floor(count) || 0);
  if (n === badgeShown) return;
  badgeShown = n;
  Notifications.setBadgeCountAsync(n).catch(() => {
    badgeShown = null; // try again next time
  });
}
// The count once the app knows it: not from the phone's saved copy before the server answered
// (the pushes' number is newer then).
function knownUnread(messenger: Messenger) {
  return messenger.state.ready && !messenger.state.cached ? totalUnread(messenger) : null;
}

// Reply and Mark as read on message notifications, from the app's first moments.
startNotificationActions();

async function setup() {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('messages', {
      name: t('channel.messages'),
      importance: Notifications.AndroidImportance.HIGH,
      sound: 'default',
      vibrationPattern: [0, 250],
    });
    await Notifications.setNotificationChannelAsync('calls', {
      name: t('channel.calls'),
      importance: Notifications.AndroidImportance.MAX,
      // A 30 second ring (android/app/src/main/res/raw/ring.wav) played as a ringtone,
      // so a call rings on a locked or closed phone instead of a single beep.
      sound: 'ring.wav',
      audioAttributes: {
        usage: Notifications.AndroidAudioUsage.NOTIFICATION_RINGTONE,
        contentType: Notifications.AndroidAudioContentType.SONIFICATION,
      },
      vibrationPattern: [0, 800, 400, 800, 400, 800, 400, 800, 400, 800],
      enableVibrate: true,
      bypassDnd: true,
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    });
  }
  await Notifications.setNotificationCategoryAsync('call', [
    {
      identifier: 'answer',
      buttonTitle: t('call.answer'),
      options: {opensAppToForeground: true},
    },
    {
      identifier: 'decline',
      buttonTitle: t('call.decline'),
      options: {opensAppToForeground: true, isDestructive: true},
    },
  ]);
  await Notifications.setNotificationCategoryAsync(
    MESSAGE_CATEGORY,
    messageActions(),
  );
  await Notifications.setNotificationCategoryAsync('missed', [
    {
      identifier: 'call-back',
      buttonTitle: t('call.back'),
      options: {opensAppToForeground: true},
    },
  ]);
}

// Phones that save battery hard (Xiaomi, Huawei, Samsung) can hold back the call push
// until the phone is unlocked. Ask once to let the app run in the background.
async function askBatteryOnce() {
  if (Platform.OS !== 'android') return;
  if (await AsyncStorage.getItem(BATTERY_KEY).catch(() => '1')) return;
  if (await nativeCalls.batteryExempt()) return;
  await AsyncStorage.setItem(BATTERY_KEY, '1').catch(() => {});
  Alert.alert(
    t('battery.title'),
    t('battery.body', {app: appName()}),
    [
      {text: t('not.now'), style: 'cancel'},
      {text: t('diag.allow'), onPress: () => nativeCalls.requestBatteryExemption()},
    ],
  );
}

// Push needs a real phone and the Expo project id (see MESSENGER.md); without them the
// app still works and notifies only while open.
async function register() {
  if (!Device.isDevice || !EXPO_PROJECT_ID) return;
  const current = await Notifications.getPermissionsAsync();
  const granted =
    current.granted || (await Notifications.requestPermissionsAsync()).granted;
  if (!granted) return;
  const {data: token} = await Notifications.getExpoPushTokenAsync({
    projectId: EXPO_PROJECT_ID,
  });
  await relay('devices.register', {
    token,
    platform: Platform.OS === 'ios' ? 'ios' : 'android',
    ...(await deviceInfo()),
  });
  await AsyncStorage.setItem(TOKEN_KEY, token);
  thisDevice.set('expo', token);
  // iPhone: also the VoIP token, so calls ring through CallKit like a phone call.
  const voip = callKit.voipToken();
  if (voip) await registerVoip(voip);
  // Android: also the phone's own Firebase token, so the panel can send a call straight
  // through Firebase (faster, high priority, short-lived) instead of through Expo. A
  // panel that doesn't know 'android-fcm' yet refuses it; Expo pushes still ring.
  if (Platform.OS === 'android') await registerFcm().catch(() => {});
}
async function registerFcm(given?: string) {
  const token = given ?? (await Notifications.getDevicePushTokenAsync()).data;
  if (typeof token !== 'string' || !token) return;
  // A rotated token: the panel forgets the old one (same phone, same channel).
  await relay('devices.register', {
    token,
    platform: 'android-fcm',
    ...(await deviceInfo()),
  });
  await AsyncStorage.setItem(FCM_KEY, token);
  thisDevice.set('fcm', token);
}
// Which phone the tokens belong to: one installation id (Android), and the model, so the
// panel rings each phone once and its call trail names the phone. Also the app update it runs.
async function deviceInfo() {
  const deviceId = await nativeCalls.deviceId();
  // The installed APK's version, from builds with the in-app updater (the App updates page).
  const app = await installedApp();
  return {
    ...(deviceId ? {deviceId} : {}),
    ...(app?.updater || app?.store ? {appVersion: versionLabel(app)} : {}),
    ...(Device.modelName ? {model: Device.modelName.slice(0, 80)} : {}),
    // Which app update this phone runs (the panel's App updates page).
    ...updateInfo(),
  };
}
async function registerVoip(token: string) {
  await relay('devices.register', {
    token,
    platform: 'ios-voip',
    ...(await deviceInfo()),
  });
  await AsyncStorage.setItem(VOIP_KEY, token);
  thisDevice.set('voip', token);
}
// Signing out of Messenger stops this phone getting the employee's messages. Even if
// the panel can't be told (the session already ended), dropping the phone's push
// registration makes the token invalid, and the panel forgets it on the next send.
export async function unregisterPush() {
  const token = await AsyncStorage.getItem(TOKEN_KEY).catch(() => null);
  thisDevice.set('expo', null);
  thisDevice.set('fcm', null);
  thisDevice.set('voip', null);
  setReportUser(null);
  const fcm = await AsyncStorage.getItem(FCM_KEY).catch(() => null);
  await AsyncStorage.removeItem(FCM_KEY).catch(() => {});
  if (fcm) await relay('devices.unregister', {token: fcm}).catch(() => {});
  await AsyncStorage.removeItem(TOKEN_KEY).catch(() => {});
  if (token) await relay('devices.unregister', {token}).catch(() => {});
  const voip = await AsyncStorage.getItem(VOIP_KEY).catch(() => null);
  await AsyncStorage.removeItem(VOIP_KEY).catch(() => {});
  if (voip) await relay('devices.unregister', {token: voip}).catch(() => {});
  if (Device.isDevice)
    await Notifications.unregisterForNotificationsAsync().catch(() => {});
  await Notifications.dismissAllNotificationsAsync().catch(() => {});
  nativeCalls.signedOut();
  setBadge(0);
}

onBeforeSignOut(unregisterPush);

type JoinCall = (
  call: Call,
  video: boolean,
  answer: boolean,
  title?: string,
) => unknown;

// What the app knows about a call from the alert alone, enough to open its screen.
// The real call replaces it as soon as calls.join answers.
function callFromAlert(me: string, data: any): Call {
  return {
    id: data.callId,
    conversationId: data.conversationId,
    conversationKind:
      messengerRef?.convs.get(data.conversationId)?.kind === 'group'
        ? 'group'
        : 'direct',
    video: !!data.video,
    startedBy: '',
    startedAt: new Date().toISOString(),
    answeredAt: null,
    endedAt: null,
    endReason: null,
    members: [{user: me, state: 'ringing'}],
  };
}

// Answer or decline a ringing call from a notification button. Returns true when that
// settled it; false means "just open the chat" (already answered elsewhere, or over).
async function respondToCall(
  me: string,
  join: JoinCall,
  data: any,
  action: 'answer' | 'decline',
): Promise<boolean> {
  // Answer: the call screen opens straight away ("Connecting…") and joins. Nothing is
  // checked first: calls.join itself refuses a call that is over or was answered on
  // another device, and the call screen then says why. No waiting for Messenger to load
  // or sync, and no need to open the chat.
  if (action === 'answer') {
    dismissCallNotifications(data.callId);
    nativeCalls.stopRinging(data.callId);
    reportEvent(`answer_opening_call_screen ${data.callId}`);
    join(callFromAlert(me, data), !!data.video, true, data.title || undefined);
    return true;
  }
  // Decline (only reaches the app without the panel's declineUrl): check the call is
  // still ringing for me first, so a late Decline never touches a call answered
  // elsewhere. The app may have just started: try twice before giving up.
  const live = async () =>
    (await relay<{calls: Call[]}>('calls.live')).calls;
  let calls: Call[] | null = await live().catch(() => null);
  if (!calls)
    calls = await new Promise<Call[] | null>(resolve =>
      setTimeout(() => live().then(resolve, () => resolve(null)), 1500),
    );
  const call = calls?.find(x => x.id === data.callId);
  const mine = call?.members.find(m => m.user === me)?.state;
  dismissCallNotifications(data.callId);
  nativeCalls.stopRinging(data.callId);
  nativeCalls.ended(data.callId);
  reportEvent(
    `call_state_verified ${data.callId} ${action}: ${
      calls ? (call ? `call ${call.status ?? 'live'}, mine ${mine}` : 'over') : 'unreachable'
    }`,
  );
  if (call && mine === 'ringing')
    await relay('calls.decline', {
      callId: call.id,
      devices: thisDevice.tokens(),
    }).catch(() => {});
  return true;
}

// The Android call alert opens the app on dmworkspace://call?action=...&callId=...
function parseCallLink(url: string | null) {
  const m = url && /^dmworkspace:\/\/call\?(.*)$/.exec(url);
  if (!m) return null;
  const q: Record<string, string> = {};
  m[1].split('&').forEach(pair => {
    const [k, v = ''] = pair.split('=');
    try {
      q[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, ' '));
    } catch {}
  });
  if (!q.callId || !q.conversationId) return null;
  return {
    action: q.action,
    data: {
      type: 'call',
      callId: q.callId,
      conversationId: q.conversationId,
      video: q.video === '1',
      title: q.title || '',
    },
  };
}

// Opening the chat; a call still ringing shows its screen from the live calls. While the
// app is still starting, the chat opens as soon as the navigation is ready.
function openCallChat(messenger: Messenger, data: any) {
  openChat(data.conversationId);
  if (data.type === 'call') messenger.resync();
}

// The call alert itself was tapped (not Answer or Decline): if the call is still ringing
// for me, its screen comes up at once with Answer and Decline, instead of only the chat
// opening while the ring stays in the notification.
async function showRingingCall(me: string, present: (call: Call) => void, data: any) {
  if (data.type !== 'call' || !data.callId) return;
  const live = () => relay<{calls: Call[]}>('calls.live').then(r => r.calls);
  let calls: Call[] | null = await live().catch(() => null);
  if (!calls)
    calls = await new Promise<Call[] | null>(resolve =>
      setTimeout(() => live().then(resolve, () => resolve(null)), 1000),
    );
  const call = calls?.find(x => x.id === data.callId);
  const mine = call?.members.find(m => m.user === me)?.state;
  reportEvent(`call_alert_tapped ${data.callId}: ${call ? `mine ${mine}` : calls ? 'over' : 'unreachable'}`);
  if (call && !call.endedAt && mine === 'ringing') present(call);
}

export function PushBridge() {
  const {messenger} = useMessenger();
  const calls = useCalls();
  const callsRef = useRef(calls);
  callsRef.current = calls;
  useEffect(() => {
    messengerRef = messenger;
    setLiveMessenger(messenger);
    setReportUser(messenger.me);
    // This phone's tokens from last time, until register() confirms them.
    AsyncStorage.multiGet([TOKEN_KEY, VOIP_KEY, FCM_KEY])
      .then(([[, expo], [, voip], [, fcm]]) => {
        thisDevice.set('expo', expo);
        thisDevice.set('voip', voip);
        thisDevice.set('fcm', fcm);
      })
      .catch(() => {});
    setup()
      .then(register)
      .then(askBatteryOnce)
      .catch(() => console.warn('Push notifications are not available.'));
    // Back in the app: clear call notifications for calls that are over, and message
    // notifications of the chat on screen and of chats read meanwhile (on another
    // device), once the catch-up has the real unread counts.
    const clean = () => {
      // Kept pushes the panel's copy has caught up with are no longer needed (after the catch-up).
      void settleInbox(messenger.threads, nativeCalls.pushInbox, nativeCalls.dropPushInbox);
      dismissCallNotifications(
        undefined,
        new Set([...messenger.liveCalls.values()].map(c => c.id)),
      );
      if (messenger.state.active) dismissChatNotifications(messenger.state.active);
      if (messenger.state.connection === 'online' && !messenger.state.cached)
        dismissReadChats(id => {
          const c = messenger.convs.get(id);
          return c ? c.unread || (c.markedUnread ? 1 : 0) : null;
        });
    };
    // Messages in the tray are in their chats on every return to the app (and at start, below).
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') {
        void seedTray(messenger.seed);
        void seedInbox(messenger.seed, nativeCalls.pushInbox);
        setTimeout(clean, 3000); // after the catch-up
      }
      // Leaving the app: the icon shows what is unread right now.
      if (state === 'background') {
        const n = knownUnread(messenger);
        if (n !== null) setBadge(n);
      }
    });
    setTimeout(clean, 5000);
    // Firebase rotates an Android phone's token now and then: register the new one at
    // once, or calls sent straight through Firebase would stop reaching this phone.
    const rotated = Notifications.addPushTokenListener(({data, type}) => {
      if (Platform.OS === 'android' && type === 'android' && typeof data === 'string')
        registerFcm(data).catch(() => {});
    });
    return () => {
      messengerRef = null;
      setLiveMessenger(null);
      sub.remove();
      rotated.remove();
    };
  }, [messenger]);

  // At start, once the chats saved on the phone are back (a chat not there yet is skipped).
  const ready = messenger.state.ready;
  useEffect(() => {
    if (ready) {
      void seedTray(messenger.seed);
      void seedInbox(messenger.seed, nativeCalls.pushInbox);
    }
  }, [ready, messenger]);

  // The app icon follows the unread count: a message arriving, a chat read here or on
  // another device, muted, archived or marked unread.
  const unread = knownUnread(messenger);
  useEffect(() => {
    if (unread !== null) setBadge(unread);
  }, [unread]);

  // Chats read on another device while this phone wasn't listening: their notifications go
  // once the catch-up after (re)opening the app has the real unread counts. It waits for that
  // moment rather than a fixed delay, which a slow reconnect used to miss.
  const sweepPending = useRef(true);
  useEffect(() => {
    const sub = AppState.addEventListener('change', next => {
      if (next === 'active') sweepPending.current = true;
    });
    return () => sub.remove();
  }, []);
  const caughtUp =
    messenger.state.connection === 'online' &&
    !messenger.state.cached &&
    !messenger.state.syncing;
  useEffect(() => {
    if (!caughtUp || !sweepPending.current) return;
    sweepPending.current = false;
    dismissReadChats(id => {
      const c = messenger.convs.get(id);
      return c ? c.unread || (c.markedUnread ? 1 : 0) : null;
    });
  }, [caughtUp, messenger]);

  // A chat read here or on another device while the app runs: its notifications leave
  // the tray. Opening a chat counts as reading it.
  const unreadBefore = useRef(new Map<string, number>());
  const shownBefore = useRef<string | null>(null);
  useEffect(() => {
    const before = unreadBefore.current;
    const now = new Map<string, number>();
    for (const c of messenger.convs.values()) {
      const n = c.unread || 0;
      now.set(c.id, n);
      if (!n && (before.get(c.id) || 0) > 0) dismissChatNotifications(c.id);
    }
    unreadBefore.current = now;
    const shown = AppState.currentState === 'active' ? messenger.state.active : null;
    if (shown && shown !== shownBefore.current) dismissChatNotifications(shown);
    shownBefore.current = shown;
  });

  useEffect(() => {
    async function handle(response: Notifications.NotificationResponse | null) {
      if (!response) return;
      const once = `${response.notification.request.identifier}:${response.actionIdentifier}`;
      if (handled.has(once)) return;
      handled.add(once);
      const data: any = response.notification.request.content.data || {};
      if (!data.conversationId) return;
      // Reply and Mark as read are notificationActions.ts's. Android's Reply opens the
      // app: into that chat.
      if (isMessageAction(response)) {
        if (response.actionIdentifier === REPLY && Platform.OS === 'android') {
          seedPush(messenger.seed, data);
          openChat(data.conversationId);
        }
        return;
      }
      // "Missed call from X" → Call back.
      if (response.actionIdentifier === 'call-back') {
        dismissCallNotifications(data.callId);
        return callsRef.current.start(data.conversationId, !!data.video);
      }
      if (
        data.type === 'call' &&
        (response.actionIdentifier === 'answer' ||
          response.actionIdentifier === 'decline')
      ) {
        const settled = await respondToCall(
          messenger.me,
          (c, v, a) => callsRef.current.join(c, v, a),
          data,
          response.actionIdentifier,
        );
        if (settled) return;
      }
      if (data.type === 'call')
        void showRingingCall(messenger.me, c => callsRef.current.present(c), data);
      // The message the push carries is in its chat before the chat opens, also offline.
      seedPush(messenger.seed, data);
      openCallChat(messenger, data);
    }
    Notifications.getLastNotificationResponseAsync().then(handle);
    const sub = Notifications.addNotificationResponseReceivedListener(handle);
    return () => sub.remove();
  }, [messenger]);

  // iPhone: Answer and Decline on CallKit's screen (live, or from before JavaScript
  // started: a cold start from the lock screen). Apple's token can also arrive late.
  useEffect(() => {
    async function onAction(action: CallKitAction) {
      const once = `ck:${action.event}:${action.callId}`;
      if (!action.callId || handled.has(once)) return;
      handled.add(once);
      const data = {
        type: 'call',
        callId: action.callId,
        conversationId: action.conversationId,
        video: action.video,
      };
      // A call back from the Phone app's Recents (or Siri).
      if (action.event === 'DmCallKitStart') {
        if (action.conversationId) {
          openChat(action.conversationId);
          callsRef.current.start(action.conversationId, !!action.video);
        }
        return;
      }
      if (action.event === 'DmCallKitAnswer') {
        if (
          await respondToCall(
            messenger.me,
            (c, v, a) => callsRef.current.join(c, v, a),
            data,
            'answer',
          )
        )
          return;
        return openCallChat(messenger, data);
      }
      // Hung up or declined on CallKit's screen.
      if (callsRef.current.current?.call?.id === action.callId)
        return DeviceEventEmitter.emit('DmCallsHangup', action.callId);
      relay('calls.decline', {
        callId: action.callId,
        devices: thisDevice.tokens(),
      }).catch(() => {});
    }
    // Kept by callEntry.ts while Messenger wasn't open, and CallKit's own leftovers.
    takeCallKitActions().forEach(a => void onAction(a));
    const stop = callKit.onAction(a => void onAction(a));
    const token = callKit.onToken(voip => void registerVoip(voip).catch(() => {}));
    return () => {
      stop();
      token?.remove();
    };
  }, [messenger]);

  // Android: hung up from a headset, car or watch while it was only ringing here (no
  // call screen to end): that is a Decline.
  useEffect(
    () =>
      onNativeHangUp(id => {
        if (!id || callsRef.current.current?.call?.id === id) return;
        relay('calls.decline', {callId: id, devices: thisDevice.tokens()}).catch(
          () => {},
        );
      }),
    [],
  );

  // Android: the call alert's tap, Answer and Decline arrive as a dmworkspace://call link.
  useEffect(() => {
    async function onLink(url: string | null) {
      const link = parseCallLink(url);
      if (!link || !url || handled.has(url)) return;
      handled.add(url);
      if (link.action === 'answer' || link.action === 'decline') {
        const settled = await respondToCall(
          messenger.me,
          (c, v, a, t) => callsRef.current.join(c, v, a, t),
          link.data,
          link.action,
        );
        if (settled) return;
      }
      void showRingingCall(messenger.me, c => callsRef.current.present(c), link.data);
      openCallChat(messenger, link.data);
    }
    Linking.getInitialURL().then(onLink, () => {});
    // Links that came while Messenger wasn't open (callEntry.ts).
    takeCallLinks().forEach(url => void onLink(url));
    const sub = Linking.addEventListener('url', ({url}) => void onLink(url));
    return () => sub.remove();
  }, [messenger]);
  return null;
}
