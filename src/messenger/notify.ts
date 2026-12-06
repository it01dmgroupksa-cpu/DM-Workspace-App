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

// A chat's message notifications leave the tray once it is read: replied to or marked
// read from a notification, opened here, or read on another device. Only message
// notifications: a "reply not sent" notice stays until it is dealt with.
export async function dismissChatNotifications(conversationId: string) {
  try {
    for (const n of await Notifications.getPresentedNotificationsAsync()) {
      const data: any = n.request.content.data || {};
      if (data.type === 'message' && data.conversationId === conversationId)
        await Notifications.dismissNotificationAsync(n.request.identifier);
    }
  } catch {
    /* best effort */
  }
}
// After a catch-up: notifications of chats that have nothing unread any more (read on
// another device while this phone wasn't listening).
export async function dismissReadChats(unread: (conversationId: string) => number | null) {
  try {
    for (const n of await Notifications.getPresentedNotificationsAsync()) {
      const data: any = n.request.content.data || {};
      if (data.type === 'message' && unread(data.conversationId) === 0)
        await Notifications.dismissNotificationAsync(n.request.identifier);
    }
  } catch {
    /* best effort */
  }
}
