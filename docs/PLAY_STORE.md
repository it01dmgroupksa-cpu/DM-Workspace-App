# Publishing Durar on Google Play

The **play** build (`productFlavors` in `android/app/build.gradle`, versionCode 4 / "1.3" and up) is
ready for Play: target API 36, Android App Bundle, no self-updater, no `REQUEST_INSTALL_PACKAGES`,
no direct battery-exemption prompt (`android/app/src/play/AndroidManifest.xml`). What is left is
done in the Play Console and can't be done from the code.

## 1. Build the bundle

On the PC with the release keystore (see BUILD_APK.md):

```
cd android
.\gradlew bundlePlayRelease
```

Upload `android/app/build/outputs/bundle/playRelease/app-play-release.aab`. Every upload needs a
higher `versionCode` than the last one on Play.

## 2. Signing: keep the same key (do this right the first time)

Phones already have the APK signed with `dm-upload.keystore`. For Play to update those phones (and
for the panel's APKs to keep updating Play installs), **Play must sign with that same key**:

- Play Console > Create app > App integrity > App signing > **Use a key from a Java keystore**, and
  follow its steps (Google's PEPK tool exports the key from `dm-upload.keystore`).
- If Play generates its own key instead, Play installs and APK installs can't replace each other:
  people would have to uninstall first. This choice can't be changed later.

## 3. Choose how it is published

The app is for employees only (sign-in with an ERP account). Options:

- **Private app (Managed Google Play)**: only our organisation sees it. Needs Google Workspace or
  an EMM. Lightest review.
- **Closed testing track**: invite the staff emails (or a Google Group). Not in public search.
- **Production (public)**: anyone can find it, but only staff can sign in. Full review.

For a new personal developer account, Google requires 12 testers on closed testing for 14 days
before production. An organisation account doesn't.

## 4. App content forms (Policy > App content)

| Form | What to answer |
| --- | --- |
| Privacy policy | A public URL. **Still needed:** there is no privacy page yet. |
| App access | "All or some functionality is restricted": give the reviewer a test ERP account (user and password) with Messenger access, and say: sign in, open Messenger. |
| Ads | No ads. |
| Content rating | Questionnaire: business / communication app; users can talk to each other (only colleagues). |
| Target audience | 18 and over. |
| Data safety | See section 5. |
| Government app / Financial features / Health | No. |
| Foreground service types | See section 6. |
| Full-screen intent | "Calling": incoming calls ring over the lock screen. |

## 5. Data safety (what the app collects)

All data goes to our own servers (the panel and ERP) over HTTPS, except crash reports (Firebase
Crashlytics) and push delivery (Firebase Cloud Messaging, Expo). Nothing is sold or used for ads.

| Data type | Collected | Why | Optional |
| --- | --- | --- | --- |
| Name, email address, user id (ERP account) | Yes | App functionality, account management | No |
| Messages (chats) | Yes | App functionality | No |
| Photos and videos (sent in chats, profile photo) | Yes | App functionality | Yes |
| Audio (voice notes, calls) | Yes | App functionality | Yes |
| Files and documents (sent in chats) | Yes | App functionality | Yes |
| Precise and approximate location (only when someone shares a location in a chat) | Yes | App functionality | Yes |
| Crash logs, diagnostics | Yes | Analytics (crash reports) | No |
| Device or other IDs (push token, installation id) | Yes | App functionality (notifications, calls) | No |

- Data is encrypted in transit: **Yes**. The phone's message cache is also encrypted (Keystore).
- Users can ask for their data to be deleted: **Yes**, through IT (accounts are company accounts,
  created and removed by IT, never in the app). Give the IT contact or a page in the form.

## 6. Permissions Play asks about

| Permission | Why (for the declaration) |
| --- | --- |
| `FOREGROUND_SERVICE_PHONE_CALL` | Voice and video calls keep running with the screen off (OngoingCallService, RingService). Needs a short video: start a call, lock the phone, the call continues. |
| `FOREGROUND_SERVICE_MICROPHONE` | Calls, and a locked voice note keeps recording with the screen off. |
| `FOREGROUND_SERVICE_CAMERA` | Video calls keep the camera with the app in the background (picture-in-picture). |
| `USE_FULL_SCREEN_INTENT` | Incoming calls ring over the lock screen (a calling app). |
| `MANAGE_OWN_CALLS` | The call is reported to Android (Bluetooth, car, "Hold & Accept"). |
| `ACCESS_FINE_LOCATION` | Only when the person shares their location in a chat; never in the background. |
| `CAMERA`, `RECORD_AUDIO` | Calls, photos, voice notes. |

`REQUEST_INSTALL_PACKAGES` and `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` are removed from the play
build, so they need no declaration.

## 7. Store listing

- Name: Durar. Short and full description, app icon 512 x 512, feature graphic 1024 x 500, at least
  2 phone screenshots (use a test account, no real customer data).
- Category: Business. Contact email: the IT address.

## After it is live

- The in-app updater stays for phones that installed the APK. A phone that installs from Play is
  never offered an APK (`store` in `appVersion`); Play updates it.
- Silent JavaScript updates (EAS) reach Play installs too: Play allows them, because the
  native code doesn't change.
