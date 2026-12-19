import {createContext} from 'react';
import {createNavigationContainerRef} from '@react-navigation/native';

export type MessengerStack = {
  Chats: undefined;
  // Settings (the chat list's menu), and Android's background settings guide (from Settings,
  // the call check and its popup).
  Settings: undefined;
  BatteryGuide: undefined;
  Chat: {id: string; focus?: string};
  Info: {id: string};
  // A chat's "Media, links and docs" (from contact or group info).
  Media: {id: string; tab?: 'media' | 'docs' | 'links'};
  // broadcast: 'new' makes a broadcast list; a list's id edits that list (its name and recipients).
  NewChat: {group?: boolean; addTo?: string; broadcast?: string};
  // Broadcast lists (broadcasts.ts): mine, and one list with what I sent to it.
  Broadcasts: undefined;
  Broadcast: {id: string};
  // "Call check": what on this phone can stop calls ringing (Android).
  Diagnostics: undefined;
  // "Waiting for me": approval cards waiting for this person (waiting.ts).
  Pending: undefined;
  // "Report a problem": tell IT what went wrong, with a screenshot and the app's own diagnostics.
  ReportProblem: undefined;
};

// The app's NavigationContainer uses this, so a tapped notification can open a chat.
export const navigationRef = createNavigationContainerRef<any>();

// A chat asked for while the app was still starting (a tapped notification): it opens
// as soon as the navigation is ready (navigationReady), however long the start takes.
let waiting: {id: string; focus?: string} | null = null;

// Messenger is also a screen of its own over the app, reachable whether or not the
// other tabs are signed in; notifications open chats there.
export function openChat(id: string, focus?: string) {
  if (
    !navigationRef.isReady() ||
    !navigationRef.getRootState()?.routeNames?.includes('Messenger')
  ) {
    waiting = {id, focus};
    return false;
  }
  waiting = null;
  navigationRef.navigate('Messenger', {
    screen: 'Chat',
    params: {id, focus},
    initial: false,
  });
  return true;
}
// The app's NavigationContainer calls this when it is ready.
export function navigationReady() {
  const chat = waiting;
  waiting = null;
  if (chat) openChat(chat.id, chat.focus);
}

// True for the standalone Messenger screen, which gets a back arrow to the app.
export const StandaloneContext = createContext(false);
