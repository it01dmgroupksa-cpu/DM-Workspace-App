# The next iOS build: from main, and the end of the ios/* branches

This is a handoff for the Claude session on the Mac, the only machine that can build and
submit the iPhone app. This repository is public: never add names, email addresses, phone
numbers, keys, passwords, server addresses or `.env` files to it, and never paste them into a
commit, a PR or a file.

## Where things stand

There are two iOS lines today, and an older second app:

| What | Bundle id | Native code | Silent updates (EAS) |
|---|---|---|---|
| The App Store app today (version 1.1) | `com.dmworkspaceapp` | built from commit `7adb1fa` | runtime `2`, published from `ios/*` branches (newest: `ios/market-lunch`) |
| The build prepared on main (1.2, not on the App Store) | `com.dmworkspaceapp` | main: DurarNotify, DurarShare, SecureBox, push inbox, call audio, CallKit call back, background location | runtime `3` today, `4` after draft PR #104 "Merge only when building the next APK and iOS build" (branch `release/next-binary`) |
| The old app "DM Workspace App" | `org.reactjs.native.example.DMAppTests` | very old | none. Expo has no push credentials for this bundle, so every message push to it fails (`InvalidCredentials`). In early December the CEO's iPhones and a few managers were on it; ask the user who still is. |

Because iPhones run the `7adb1fa` native code, every iOS change since early December was
cherry-picked onto an `ios/*` branch and published from there. Android publishes from main.
The goal: the next App Store build is made from main, and then iOS updates come from main too.

The audit in PR #103 (`chore/ios-convergence`) checked every commit on every `ios/*` branch against
main. Nothing needs porting: each one is either already on main (same patch, or the same PR
adapted to the old build), or a shim that only the old build needs (no SecureBox, no native
call tones, `relay(...).catch` instead of `tell`, a skipped seal test). The iOS fixes from
early December (`fix/ios-safe-area-top`, `fix/ios-call-mic`, `fix/ios-attach-picker`) were
merged into main as PRs #23, #33 and #21 and are still there. Main has everything the iPhone
line has, and more.

## Runtime version: one fixed string, "4", for both platforms

A silent update reaches a phone only if its runtime version equals the one built into the
app. The next builds (Android and iOS) both use the fixed string `"4"`:

- `app.json`: `"runtimeVersion": "4"`, no `ios` override
- `android/app/src/main/res/values/strings.xml`: `expo_runtime_version` = `4`
- `ios/Expo.plist` (the one in Copy Bundle Resources) and `ios/DMWorkspaceApp/Supporting/Expo.plist`:
  `EXUpdatesRuntimeVersion` = `4`

`__tests__/runtime-version.test.ts` fails if these disagree, if a policy object is used, or if
main's iOS runtime is ever `"2"` (the old App Store build: main's JavaScript would break it).

Why not `{"policy": "fingerprint"}`: the fingerprint hashes the native files byte for byte.
The Windows PC that publishes updates checks files out with CRLF line endings
(`core.autocrlf=true`); the Mac and EAS's builders use LF. The fingerprint at publish time
would not match the one built into the app, and updates would silently go to a runtime no
phone has. Several sessions also publish from worktrees that share one `node_modules`, and
the PC is slow at computing fingerprints. A fixed string is visible in `eas update:list` and
checked by the test. The rule: raise it by hand whenever native code changes, and build the
platform(s) whose native code changed.

Why `"4"` and not `"3"`: no app and no update has ever used `4` on either platform, so the new
builds start clean. Android is on `2` today; `3` was only ever set for this iOS build.

PR #104 (`release/next-binary`) is a draft on purpose: merging it moves Android to runtime `4`,
and then Android updates from main stop reaching the phones on today's APKs (1.0 to 1.4,
runtime `2`). Merge it on the day both new binaries are built, from the same main commit.

## Steps on the Mac

Do these with the user present: Apple ID two-factor prompts, the Expo login and App Store
Connect need them.

1. **Wait for the merges.** #103 (`chore/ios-convergence`) is merged into main. On build day the user (or
   the PC session) updates #104 (`release/next-binary`) from main and merges it. Then:
   ```sh
   git clone https://github.com/It01dmgroupksa-cpu/DM-Workspace-App.git   # or git pull on main
   cd DM-Workspace-App && git checkout main && git pull
   npm ci
   npx jest __tests__/runtime-version.test.ts     # must pass; app.json must say "4"
   npx tsc -p tsconfig.json --noEmit
   cd ios && pod install && cd ..
   ```
   `ios/Podfile.lock` was last refreshed on 2026-12-07. Since then main added
   `expo-task-manager` (automatic status, from a Windows PC without CocoaPods), so
   `pod install` adds it to the lock file. Commit the updated `ios/Podfile.lock` in a small PR
   to main so the next build is reproducible; it does not change the runtime version.

   If the iOS build has to happen before the Android APK, do not merge #104.
   Make a small PR that sets only iOS: `"runtimeVersion": "2"` plus `"ios": { "runtimeVersion": "4" }`
   in app.json and `4` in both Expo.plist files (the test checks it), and build from that. Android
   moves to `4` later, when #104 merges.

2. **Version and build number.** The App Store has 1.1; main says `MARKETING_VERSION = 1.2`,
   `CURRENT_PROJECT_VERSION = 2026120901` in all three targets (DMWorkspaceApp, DurarShare,
   DurarNotify). Check App Store Connect first: if a 1.2 build was ever uploaded, the new
   build number must be higher; if 1.2 was released, use 1.3. All three targets must carry the
   same version and build number, or App Store Connect rejects the extensions. `eas.json`
   uses `appVersionSource: remote` with `autoIncrement`, so an EAS build sets the build number
   itself; check the result (step 6).

3. **Signing and capabilities** (Apple Developer, team of `com.dmworkspaceapp`):
   - App ids: `com.dmworkspaceapp`, `com.dmworkspaceapp.share` (share extension),
     `com.dmworkspaceapp.notify` (notification service extension).
   - App Group `group.com.dmworkspaceapp` on all three.
   - Push Notifications on `com.dmworkspaceapp`. The entitlements file says
     `aps-environment = development`; App Store signing must turn it into `production` (check in step 6).
   - Background modes in Info.plist: audio, location, remote-notification, voip.

4. **Build.** Either:
   - EAS: `npx eas-cli build --platform ios --profile production`. Run the first one
     interactively (not `--non-interactive`): EAS must create the provisioning profiles for the two
     extensions and register the App Group. Or
   - Xcode: open `ios/DMWorkspaceApp.xcworkspace`, scheme DMWorkspaceApp, Any iOS Device,
     Product > Archive, then Distribute App > App Store Connect.

5. **Push credentials.** `npx eas-cli credentials` (iOS, production) must show a push key for
   `com.dmworkspaceapp`; message pushes go through Expo with it. Incoming calls are VoIP pushes
   that the panel sends straight to Apple with its own key, to the topic
   `<APNS_BUNDLE_ID>.voip`. Ask the user to confirm the panel's `APNS_BUNDLE_ID` is
   `com.dmworkspaceapp` (do not ask for or copy the key itself).

6. **Check the build before submitting** (unzip the .ipa, or use Xcode's Organizer):
   - `plutil -p Payload/DMWorkspaceApp.app/Info.plist`: CFBundleIdentifier `com.dmworkspaceapp`,
     display name Durar, the version and build from step 2.
   - The same version and build in `Payload/DMWorkspaceApp.app/PlugIns/DurarShare.appex/Info.plist`
     and `.../DurarNotify.appex/Info.plist`.
   - `plutil -p Payload/DMWorkspaceApp.app/Expo.plist`: `EXUpdatesRuntimeVersion` = `4`, channel
     `production`.
   - `codesign -d --entitlements :- Payload/DMWorkspaceApp.app`: `aps-environment` = `production`,
     App Group present.

7. **TestFlight, then the App Store.** Upload (`npx eas-cli submit --platform ios` or Xcode),
   test on TestFlight with the checklist below, then submit for review. In the review notes,
   explain: sign-in is for company staff (the user gives Apple a review account in App Store
   Connect, never in this repo); background location sets the employee's work status (Market,
   Break, Lunch) only between check-in and check-out, after their consent; VoIP pushes always
   show a CallKit call. Export compliance: `ITSAppUsesNonExemptEncryption` is already `false`.

Test calls and pushes on a TestFlight build, not a debug build from Xcode: a debug build gets
sandbox push tokens, and the panel sends to Apple's production servers.

## Verification checklist (TestFlight phone first, then one of the CEO's iPhones)

- [ ] A fresh install opens on the sign-in screen; signing in works, Face ID is offered, and
      Messenger shows the chats.
- [ ] The panel's App updates page lists the phone with runtime `4` (the app reports its
      runtime and update id every start).
- [ ] Silent update: with the user's go-ahead, publish main for iOS (rules below) and see the
      phone show the new update id after a restart.
- [ ] Message push with the app closed; tap opens the right chat. Then: swipe a notification
      away, turn on flight mode, open the app: the message is there (DurarNotify kept it).
- [ ] Incoming voice call with the phone locked rings as a phone call (CallKit); answer, both
      sides hear each other, mute works, hang up ends it on both phones.
- [ ] Call back from the Phone app's Recents starts a Messenger call.
- [ ] Video call: camera on, flip, both sides see each other.
- [ ] Share a photo from Photos to Durar (DurarShare) and send it.
- [ ] Nothing sits under the Dynamic Island in chats or on the call bar; the attach menu
      opens the photo and document pickers.
- [ ] Voice message records and plays; a PDF on an approval card opens; Mail opens.
- [ ] Auto status: the consent screen appears; with "Always" location allowed, leaving an
      office changes the status pill.
- [ ] Sign out, sign in again: chats come back (the encrypted saved history was wiped and reloads).

## Moving people off the old app (`DMAppTests`)

The old app is a different App Store listing, so the App Store never replaces it. Message
pushes to it fail, which matters most for the CEO's iPhones (approval cards).

For each person still on it, starting with the CEO's iPhones:
1. Install Durar (`com.dmworkspaceapp`) from the App Store, or from TestFlight while waiting for review.
2. Open it, sign in, allow notifications, microphone, camera and location when asked.
3. Send them a test message with the app closed and place a test call; both must arrive.
4. Ask the user (or the PC session) to run the panel's silent push check for that person: a
   data-only Expo push whose tickets must come back `ok`, not `InvalidCredentials`.
5. Only then delete the old app, so the person is never unreachable. Chat history comes back
   from the server.

## After the new build is live

- iOS silent updates come from main, like Android (runtime `4`):
  `npx eas-cli update --channel production --environment production --platform ios --message "..." --non-interactive`.
  No new `ios/*` branches; never publish iOS from main while app.json says `2` for iOS (the
  test prevents it).
- Right before every publish (not minutes earlier), run
  `npx eas-cli update:list --branch production --limit 4 --json --non-interactive` and make sure
  the commit of the live update is in your HEAD: several sessions publish, and publishing from
  an older base has removed others' work from phones before.
- Phones still on the old 1.1 build (runtime `2`) keep their last `ios/*` update. The App
  Store updates most of them by itself; the App updates page shows who is still on runtime `2`.
  Only for an emergency while some remain: publish once more from the newest `ios/*` tip.
- Rollback: if the new build has a blocker, pause the release in App Store Connect. The old
  build keeps working and can still get updates from the newest `ios/*` tip.

Tell the user when each of these is done: TestFlight build ready, submitted for review, live,
and each person moved off the old app.
