import * as Notifications from 'expo-notifications';

// Call notifications go stale once the call is answered, declined or over, on this
// phone or another device; clear them so the shade never offers a dead call. With
// `callId`, only that call's; otherwise every call not in `live`.
export async function dismissCallNotifications(
  callId?: string,
  live?: Set<string>,
) {
  try {
    for (const n of await Notifications.getPresentedNotificationsAsync()) {
      const data: any = n.request.content.data || {};
      if (data.type !== 'call') continue;
      if (callId ? data.callId === callId : !live?.has(data.callId))
        await Notifications.dismissNotificationAsync(n.request.identifier);
    }
  } catch {
    /* best effort */
  }
}

// The chat a message notification belongs to, or null. Expo normally hands back the push's
// data as it was sent ({type: 'message', conversationId}). When Android can't give Expo its
// saved copy of a notification back, Expo reports the notification's raw extras instead, and
// the push's data is then a JSON string under `body`. The app's own Android chat notifications
// (ChatNotifications.kt) carry type and conversationId as plain extras.
export function chatOf(n: Notifications.Notification): string | null {
  const data: any = n.request.content.data || {};
  let found: any = data;
  if (data.type !== 'message' && typeof data.body === 'string') {
    try {
      found = JSON.parse(data.body);
    } catch {
      return null;
    }
  }
  return found?.type === 'message' && typeof found.conversationId === 'string'
    ? found.conversationId
    : null;
}

// A chat's message notifications leave the tray once it is read: replied to or marked
// read from a notification, opened here, or read on another device. Only message
// notifications: a "reply not sent" notice stays until it is dealt with.
export async function dismissChatNotifications(conversationId: string) {
  try {
    for (const n of await Notifications.getPresentedNotificationsAsync())
      if (chatOf(n) === conversationId)
        await Notifications.dismissNotificationAsync(n.request.identifier);
  } catch {
    /* best effort */
  }
}
// After a catch-up: notifications of chats that have nothing unread any more (read on
// another device while this phone wasn't listening).
export async function dismissReadChats(unread: (conversationId: string) => number | null) {
  try {
    for (const n of await Notifications.getPresentedNotificationsAsync()) {
      const chat = chatOf(n);
      if (chat && unread(chat) === 0)
        await Notifications.dismissNotificationAsync(n.request.identifier);
    }
  } catch {
    /* best effort */
  }
}
