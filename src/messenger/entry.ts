import {AppState, Linking, Platform, type AppStateStatus} from 'react-native';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type {InitialState} from '@react-navigation/native';
import {navigationRef, openChat} from './navigation';
import {currentSession} from './session';
import {REPLY} from './notificationActions';
import {callKit} from './callKit';
import {collectCallKit, keepActions, keepLink} from './callEntry';

// Where the app opens. This is a workspace app first, so a normal start shows the ERP
// sign-in. Two exceptions go straight to Messenger, with the sign-in page behind it
// (Back goes there):
// - the app was opened from a message notification: that chat;
// - the employee left the app while in Messenger, a short while ago: Messenger and the
//   chat they were in. "A short while" is FRESH_HOURS: long enough to cover a meeting or
//   lunch and come back to the conversation; by the next morning the app starts at the
//   workspace again.
export const FRESH_HOURS = 3;
const PLACE_KEY = 'messenger.lastPlace';

export type Place = {chat: string | null};
type Saved = Place & {at: number};

// The chat a notification tap opens the app into. iPhone's Reply and Mark as read work
// in the background and open nothing; Android's Reply opens the app (notificationActions.ts).
export function chatFromResponse(
  response: Notifications.NotificationResponse | null,
  os: string = Platform.OS,
): string | null {
  if (!response) return null;
  const data: any = response.notification.request.content.data || {};
  if (typeof data.conversationId !== 'string' || !data.conversationId) return null;
  const action = response.actionIdentifier;
  if (action === Notifications.DEFAULT_ACTION_IDENTIFIER) return data.conversationId;
  if (action === REPLY && os === 'android') return data.conversationId;
  return null;
}

export function freshPlace(saved: Saved | null, now = Date.now()): Place | null {
  if (!saved || typeof saved.at !== 'number') return null;
  if (saved.at > now || now - saved.at > FRESH_HOURS * 3_600_000) return null;
  return {chat: typeof saved.chat === 'string' ? saved.chat : null};
}

// The navigation the app starts with when it opens in Messenger.
export function messengerStart(place: Place): InitialState {
  return {
    index: 1,
    routes: [
      {name: 'Login'},
      {
        name: 'Messenger',
        params: place.chat
          ? {screen: 'Chat', params: {id: place.chat}, initial: false}
          : undefined,
      },
    ],
  };
}

// A tap already used to pick where the app opened. The JavaScript outlives the screen
// on Android (Back closes the screen, not the app), so reopening must not reuse it.
const used = new Set<string>();
function tappedChat() {
  let response: Notifications.NotificationResponse | null = null;
  try {
    response = Notifications.getLastNotificationResponse();
  } catch {
    return null;
  }
  if (!response) return null;
  const key = `${response.notification.request.identifier}:${response.actionIdentifier}`;
  if (used.has(key)) return null;
  used.add(key);
  return chatFromResponse(response);
}

async function savedPlace(): Promise<Place | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const read = AsyncStorage.getItem(PLACE_KEY)
    .then(raw => freshPlace(raw ? JSON.parse(raw) : null))
    .catch(() => null);
  // Never hold the start for long.
  const late = new Promise<null>(resolve => {
    timer = setTimeout(() => resolve(null), 1500);
  });
  return Promise.race([read, late]).finally(() => clearTimeout(timer));
}

// The chat of a call the app was opened for: an iPhone CallKit Answer from before
// JavaScript started, or Android's call link. Never holds the start for long.
async function calledChat(): Promise<string | null> {
  const answered = collectCallKit();
  if (answered) return answered;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>(resolve => {
    timer = setTimeout(() => resolve(null), 800);
  });
  const url = await Promise.race([Linking.getInitialURL().catch(() => null), late]).finally(
    () => clearTimeout(timer),
  );
  return keepLink(url);
}

// A call answered while the app shows something other than Messenger (the sign-in, a
// workspace page): into Messenger, whose PushBridge joins it. In Messenger already, the
// call screen comes up over whatever chat is open, so nothing moves.
export function intoMessengerFor(chat: string | null) {
  if (!chat) return;
  const root = navigationRef.isReady() ? navigationRef.getRootState() : null;
  if (root?.routes?.[root.index ?? 0]?.name === 'Messenger') return;
  openChat(chat);
}

let startedHidden = false;
// null: the usual ERP sign-in.
export async function startPlace(): Promise<Place | null> {
  // A call answered (or its alert tapped) from outside the app: straight into Messenger,
  // where the call joins, instead of the sign-in and a second Answer (callEntry.ts).
  const call = await calledChat();
  if (call) return {chat: call};
  const chat = tappedChat();
  if (chat) return {chat};
  // An iPhone can start the app out of sight (a call, a notification button). Where it
  // opens is decided when the employee actually opens it (watchPlace).
  if (Platform.OS === 'ios' && AppState.currentState === 'background') {
    startedHidden = true;
    return null;
  }
  const place = await savedPlace();
  // The tap can be handed over a moment after the app's code starts (Android).
  const late = tappedChat();
  return late ? {chat: late} : place;
}

// Where the employee is now, if in Messenger (and signed in to it).
export function currentPlace(): Place | null {
  if (!navigationRef.isReady() || !currentSession()) return null;
  const root = navigationRef.getRootState();
  if (root?.routes?.[root.index ?? 0]?.name !== 'Messenger') return null;
  const route: any = navigationRef.getCurrentRoute();
  const inChat = route?.name === 'Chat' || route?.name === 'Info';
  return {chat: inChat && typeof route.params?.id === 'string' ? route.params.id : null};
}
export async function rememberPlace(now = Date.now()) {
  const place = currentPlace();
  if (place)
    await AsyncStorage.setItem(PLACE_KEY, JSON.stringify({...place, at: now})).catch(
      () => {},
    );
  else await AsyncStorage.removeItem(PLACE_KEY).catch(() => {});
}

// Remembers the place each time the app leaves the front (swiping it away goes through
// the background first), and settles an iPhone start that happened out of sight.
export function watchPlace() {
  // Calls answered from outside while the app runs (callEntry.ts).
  const link = Linking.addEventListener('url', ({url}) => intoMessengerFor(keepLink(url)));
  const stopCallKit = callKit.onAction(a => intoMessengerFor(keepActions([a])));
  let previous: AppStateStatus = AppState.currentState;
  const sub = AppState.addEventListener('change', async next => {
    const was = previous;
    previous = next;
    if (was === 'active' && next !== 'active') return void rememberPlace();
    if (next === 'active') intoMessengerFor(collectCallKit());
    if (next !== 'active' || !startedHidden) return;
    startedHidden = false;
    const place = await savedPlace();
    if (!place || navigationRef.getCurrentRoute()?.name !== 'Login') return;
    if (place.chat) openChat(place.chat);
    else navigationRef.navigate('Messenger');
  });
  return () => {
    sub.remove();
    link.remove();
    stopCallKit();
  };
}
