# Building the production Android APK (Android Studio)

## One-time setup
1. Install **Android Studio** (SDK + build tools install from its SDK Manager), **JDK 17**
   (Android Studio's bundled JBR 17 works) and **Node 20+**.
2. Clone and install JS dependencies from the project root:
   ```
   git clone https://github.com/it01dmgroupksa-cpu/DM-Workspace-App
   cd DM-Workspace-App
   git checkout fix/calls-voice-camera   # or main after the PR is merged
   npm ci
   ```
3. **Create the signing key** (once; back it up, losing it means no more updates under the
   same app). Keep it OUT of the repo:
   ```
   keytool -genkeypair -v -storetype PKCS12 -keystore C:\secure\dm-upload.keystore -alias dmupload -keyalg RSA -keysize 2048 -validity 10000
   ```
4. Put the key details in `C:\Users\<you>\.gradle\gradle.properties` (not the project):
   ```
   MYAPP_UPLOAD_STORE_FILE=C:/secure/dm-upload.keystore
   MYAPP_UPLOAD_KEY_ALIAS=dmupload
   MYAPP_UPLOAD_STORE_PASSWORD=****
   MYAPP_UPLOAD_KEY_PASSWORD=****
   ```
5. (Push notifications) put `google-services.json` in `android/app/` and set
   `EXPO_PROJECT_ID` in `src/messenger/config.ts`. See MESSENGER.md.

## Every release
1. Raise `versionCode` (a whole number, +1 each release) and `versionName` in
   `android/app/build.gradle`.
2. In Android Studio: **File > Open** the `android` folder, wait for Gradle sync.
3. **Build > Generate Signed App Bundle / APK > APK**, choose the keystore from step 3, pick
   the **directRelease** variant, Finish. Or from a terminal in `android/`:
   `.\gradlew assembleDirectRelease`
4. Output: `android/app/build/outputs/apk/direct/release/app-direct-release.apk`

From versionCode 4 there are two kinds of build (`productFlavors` in `android/app/build.gradle`):
- **direct**: the APK for the panel's App updates page (below). It updates itself.
- **play**: the Google Play build: `.\gradlew bundlePlayRelease` (or Generate Signed App Bundle,
  variant **playRelease**) gives `android/app/build/outputs/bundle/playRelease/app-play-release.aab`.
  No in-app updater and no "Install unknown apps" permission: Play updates it. See
  [docs/PLAY_STORE.md](docs/PLAY_STORE.md).
Both use the same app id and keystore, so either can replace the other.

Always install the **release** build to test; debug builds are large and load JS from a dev server.

## Sending a new build to every Android phone (in-app updater)
From version 2 (`versionCode 2`, "1.1") the app updates itself:
1. Raise `versionCode` (and `versionName`) in `android/app/build.gradle` and build the signed
   **release** APK with the same keystore as always (a different key: Android refuses the update).
2. Send the APK in any Durar Messenger chat (for example to yourself or the IT group).
3. On the panel: **Messenger > App updates > Android app (APK)**, your APK is listed with the version
   read from it. Add a short "What's new" if you like and press **Publish to Android phones**.
4. Each Android phone sees it the next time Durar opens: on Wi-Fi it downloads in the background,
   then asks **Update application**; on mobile data it asks first and shows the size. Update opens
   Android's installer; one more tap on **Update** replaces the app. Chats and sign-in stay.
   The first time, Android asks to allow "Install unknown apps" for DM Workspace.
5. Phones still on version 1 (no updater) get the same message; Update downloads the APK in the
   browser and they open it to install. After that they have the updater.

A bad build can be **Withdrawn** on the same page; phones are then offered the newest one left.
Silent JavaScript updates (EAS) still work as before and need none of this; an APK is only needed
when native code changes.

## Runtime version (silent updates)
A silent update reaches only the phones whose built-in runtime version equals app.json's.
Android and iOS share one fixed value: `4`, from the APK and iOS build made the day it was
set (before that Android was `2`). Raise it only when native code changes, in `app.json`,
`android/app/src/main/res/values/strings.xml` and both iOS `Expo.plist` files;
`__tests__/runtime-version.test.ts` checks that they agree. Nothing runs it automatically (CI
runs only the secret scan): run `npx jest __tests__/runtime-version.test.ts` before every build
and every `eas update`. After a raise, phones on older APKs
get no more silent updates from main until they install the new APK: publish it on App updates
and press **Make required** the same day.

### While phones still run 1.4 (runtime 2)
Runtime 4 is also the first build with Messenger's own chat store (SQLite), so an update
published from an older commit, or rolled back to one, must never reach it (it would hide
unsent messages and drafts). Until every phone has the new APK, publish each Android update
twice from the same commit: as usual (runtime 4), then again with `DURAR_ANDROID_RUNTIME=2`
set (see `app.config.js`). Once every phone has it (App updates > Make required), runtime 2
needs no more updates.

## Why an installer may block an APK
- Not signed with your release key (debug-signed or unsigned): use the signed release build.
- `versionCode` not higher than the installed version: update refused.
- Different signing key from the installed app: uninstall first.
- "Install unknown apps" must be allowed for the app used to open the APK. Play Protect
  shows an "unknown developer" warning for any APK outside Google Play; it is not a defect.
  Publishing to Play (internal testing track) removes it.
