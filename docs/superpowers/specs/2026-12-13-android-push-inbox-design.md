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

## iPhone (added 2026-12-13, user asked for it after the Android round)

- **Panel:** message pushes to `ios` devices carry Expo `mutableContent: true` (APNs
  `mutable-content: 1`). Builds without the extension show the notification as before.
- **`ios/DurarNotify`** (Notification Service Extension, bundle `com.dmworkspaceapp.notify`,
  app group `group.com.dmworkspaceapp`, same versions and team as DurarShare): saves
  `{type, m}` of each chat push to `push-inbox/inbox.json` in the app group, then shows the
  notification unchanged at once. Same rules as Android: dedup by id, ≤500, ≤7 days.
- **Encryption:** the extension runs in its own process and can't use the app's Keychain
  key (SecureBox), so the file relies on iOS Data Protection
  (`completeFileProtectionUntilFirstUserAuthentication`); only the message is kept.
- **App:** `PushInbox.swift` in the DmCallKit module (`pushInbox` async, `dropPushInbox`,
  `clearPushInbox`), coordinated with the extension through `NSFileCoordinator`.
  `nativeCalls.pushInbox/dropPushInbox` route to it on iOS; `signedOut` empties it. The same
  `seedInbox` / `settleInbox` run on both platforms.
- **Ships with** the next iOS native build from `main` (App Store). The first EAS build with
  the new target must run interactively so EAS registers `com.dmworkspaceapp.notify` with the
  App Group and makes its provisioning profile. Swift was not compiled here (Windows): the
  EAS build is the compile check.
