import {useEffect} from 'react';
import {AppState} from 'react-native';
import * as Notifications from 'expo-notifications';
import {warmMailSession} from './mailAuth';
import {navigationRef} from '../messenger/navigation';
import {mailLinkFromPush, mailLinkUrl, type MailTarget} from './mailLinks';

// A tapped mail notification (data {kind: "mail", accountId, folder, uid}) opens Durar Mail
// at that message: the Mail screen with /mail#open=… (the block opens it). Messenger's own
// notification handling ignores these (they have no conversationId).

let waiting: string | null = null;

const mailReachable = () => navigationRef.isReady() && !!navigationRef.getRootState()?.routeNames?.includes('Mail');

export function openMailLink(target: MailTarget): boolean {
  const link = mailLinkUrl(target);
  if (!link) return false;
  if (!mailReachable()) {
    waiting = link;
    return false;
  }
  waiting = null;
  navigationRef.navigate('Mail', {link});
  return true;
}
// The app's NavigationContainer calls this when it is ready (with Messenger's).
export function mailNavigationReady() {
  warmMailSession();
  const link = waiting;
  waiting = null;
  if (!link || !mailReachable()) return;
  navigationRef.navigate('Mail', {link});
}

export function useMailPush() {
  useEffect(() => {
    const handled = new Set<string>();
    function handle(response: Notifications.NotificationResponse | null) {
      if (!response) return;
      const target = mailLinkFromPush(response.notification.request.content.data);
      if (!target) return;
      const once = `${response.notification.request.identifier}:${response.actionIdentifier}`;
      if (handled.has(once)) return;
      handled.add(once);
      openMailLink(target);
    }
    Notifications.getLastNotificationResponseAsync().then(handle, () => {});
    const sub = Notifications.addNotificationResponseReceivedListener(handle);
    // Back in the app: Mail's session is checked ahead, so Open Mail need not wait for it.
    const active = AppState.addEventListener('change', state => {
      if (state === 'active') warmMailSession();
    });
    return () => {
      sub.remove();
      active.remove();
    };
  }, []);
}
