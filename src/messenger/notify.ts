import * as Notifications from 'expo-notifications';
import type {Message} from './types';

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

// The message a push carries (data.m, an object or a JSON string): text only, the panel's
// shape. Anything malformed gives null and is ignored.
export function messageOf(data: any): Message | null {
  let m = data?.m;
  if (typeof m === 'string') {
    try {
      m = JSON.parse(m);
    } catch {
      return null;
    }
  }
  if (!m || typeof m !== 'object' || Array.isArray(m) || m.kind !== 'text') return null;
  const text = (v: unknown) => typeof v === 'string' && v.length > 0;
  if (!text(m.id) || !text(m.conversationId) || !text(m.sender) || !text(m.createdAt)) return null;
  if (typeof m.body !== 'string' || Number.isNaN(+new Date(m.createdAt))) return null;
  const out: Message = {
    id: m.id,
    conversationId: m.conversationId,
    sender: m.sender,
    kind: 'text',
    body: m.body,
    createdAt: m.createdAt,
    reactions: [],
  };
  const r = m.reply;
  if (r && typeof r === 'object' && text(r.id) && text(r.sender))
    out.reply = {id: r.id, sender: r.sender, ...(typeof r.body === 'string' ? {body: r.body} : {})};
  if (Array.isArray(m.mentions)) out.mentions = m.mentions.filter((u: unknown) => typeof u === 'string');
  return out;
}

// Puts the message of a tapped push (or one in the tray) in its chat.
export function seedPush(seed: (m: Message) => void, data: any) {
  try {
    const m = messageOf(data);
    if (m) seed(m);
  } catch {
    /* best effort */
  }
}

// The chat pushes the Android app kept while it wasn't on screen (PushInbox.kt, builds from
// 2026-12-13): each is a push's data as JSON. null or a failure (older builds, iPhones): none.
type InboxRead = () => Promise<string[] | null>;
async function inboxMessages(read: InboxRead): Promise<Message[]> {
  const out: Message[] = [];
  for (const raw of (await read()) || []) {
    try {
      const m = messageOf(JSON.parse(raw));
      if (m) out.push(m);
    } catch {
      /* one unreadable entry: skipped */
    }
  }
  return out;
}
// Kept pushes go into their chats like the tray's notifications (seeded: shown, not saved),
// also when the notification was swiped away or the phone is offline now.
export async function seedInbox(seed: (m: Message) => void, read: InboxRead) {
  try {
    for (const m of await inboxMessages(read)) seed(m);
  } catch {
    /* best effort */
  }
}
// After a catch-up: the kept pushes whose message the phone now has from the panel itself (in
// its chat, not only seeded) are forgotten. The rest stay (up to 500, 7 days: PushInbox.kt).
export async function settleInbox(
  threads: Map<string, {list: Message[]}>,
  read: InboxRead,
  drop: (ids: string[]) => void,
) {
  try {
    const done = (await inboxMessages(read))
      .filter(m => threads.get(m.conversationId)?.list.some(x => x.id === m.id && !x.seeded))
      .map(m => m.id);
    if (done.length) drop(done);
  } catch {
    /* best effort */
  }
}

// Every message notification in the tray that carries its message: on app start and each
// return to the foreground. Android may hand the push's data back as a JSON string under body.
export async function seedTray(seed: (m: Message) => void) {
  try {
    for (const n of await Notifications.getPresentedNotificationsAsync()) {
      let data: any = n.request.content.data || {};
      if (data.type !== 'message' && typeof data.body === 'string') {
        try {
          data = JSON.parse(data.body);
        } catch {
          continue;
        }
      }
      if (data?.type === 'message') seedPush(seed, data);
    }
  } catch {
    /* can reject on some platforms */
  }
}
