import * as Notifications from 'expo-notifications';

// The number on the app icon: Messenger's unread chats plus Durar Mail's unread Inbox.
// Messenger tells its count through setChatBadge (push.tsx), the Mail screen through
// setMailBadge (the page posts durar-mail-unread). Mail's count is known only while Mail
// is open or since it was last open; while the app is closed the panel's chat pushes set
// the icon (chats only).
let chat = 0;
let mail = 0;
let shown: number | null = null;

const clean = (n: number) => Math.max(0, Math.floor(Number(n)) || 0);

function apply() {
  const total = chat + mail;
  if (total === shown) return;
  shown = total;
  Promise.resolve(Notifications.setBadgeCountAsync?.(total)).catch(() => {
    shown = null; // try again next time
  });
}

export function setChatBadge(count: number) {
  chat = clean(count);
  apply();
}
export function setMailBadge(count: number) {
  mail = clean(count);
  apply();
}
export const mailBadge = () => mail;
// Tests only.
export function resetBadgeForTests() {
  chat = 0;
  mail = 0;
  shown = null;
}
