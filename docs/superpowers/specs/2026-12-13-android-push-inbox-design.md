# Android push inbox: chat pushes kept on the phone

**Why.** WhatsApp shows a message that arrived by push even if its notification was swiped
away and the phone is offline when the app opens. Durar only seeded messages still in the
tray (`seedTray`), so a dismissed notification's message waited for the network. Follow-up
"native" item from the Messenger sync work (ceopanel spec 2026-12-12-messenger-whatsapp-sync).

**Decided (user, 2026-12-13).** Android only, shipped with the versionCode 4 APK. iPhone
(needs a Notification Service Extension and an App Store build) and an SQLite store are
not in this round.

**Approaches considered.**
1. Android inbox written by the push service, read by JS (chosen): small, uses the native
   push path that already runs for every chat push.
2. Android + iPhone extension: waits on an App Store build the user must start.
3. Also move the chat cache to SQLite: biggest risk to saved history for little gain now
   (Android AsyncStorage is already SQLite; build 4 has a 30 MB budget; search is batched).

**Design.**
- `PushInbox.kt`: `CallMessagingService` saves every chat push carrying its message (`m`)
  while the app is not on screen. Only `{type, m}` is kept, never the signed Reply/Read
  links. One SecureBox-sealed text in private SharedPreferences (committed), deduplicated
  by message id, at most 500 entries and 7 days. Not sealable: not kept.
- `DmCallsModule.pushInbox()` returns the kept pushes; `dropPushInbox(ids)` removes some;
  `signedOut()` empties it.
- JS (`notify.ts`): `seedInbox` seeds them like tray notifications (shown, marked
  `seeded`, never written to the saved history) at start and on every return to the app.
  `settleInbox` (in the clean-up after the catch-up) drops the ones whose chat now holds the
  panel's own copy. Entries stay until then, so an offline restart still shows them.
- Muted chats get no push from the panel (except mentions), so they aren't kept.
- Older builds and iPhones: `pushInbox` is missing, so nothing happens.

**Left to the builder.** Kotlin compile check here; on-device check after the user builds the
APK: swipe a notification away, go offline, open the app, the message is in its chat.
