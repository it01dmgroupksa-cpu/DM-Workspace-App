# End-to-end tests with Maestro (Android)

The flows in [`.maestro/`](../.maestro) drive the real app on an Android phone or emulator,
against the live panel and ERP, with a test account. They are **not run in CI** (CI runs the
typecheck, Jest and ESLint: `.github/workflows/ci.yml`). Run them by hand before a release, or
after a change to sign-in, Messenger, approval cards, calls or visit photos.

| Flow | What it does | What it leaves behind |
| --- | --- | --- |
| `sign-in.yaml` (tag `smoke`) | Signs in on the app's sign-in page, opens the menu | Nothing |
| `send-message.yaml` | Opens the test chat in Messenger, sends a message, waits for its tick | One message, `Maestro test <random>`, in the test chat |
| `open-approval-card.yaml` | Opens an approval group, opens a card's Items or Details popup, closes it | Nothing: it never taps Approve, Reject, Hold or Open in ERP, and opens only Items or Details, which only read (Cost calculator can make a Quotation Cost Calculator in ERP, so the flow never opens it) |
| `call.yaml` | Voice-calls the second test account, waits for the call screen, ends the call | A short missed call for the second test account |
| `customer-visit-camera.yaml` | Opens Customer Visit Photo up to the camera | Nothing: it stops before the shutter, so no photo, message or ERP record |

`subflows/` holds the shared steps (signing in, opening Messenger, opening a chat, closing
pop-ups, answering Android's permission dialog).

## 1. What you need

- **Maestro CLI** (needs Java 17 or newer). Windows: download `maestro.zip` from the latest
  release on github.com/mobile-dev-inc/maestro, unzip it, and add its `bin` folder to `PATH`.
  macOS / Linux: `curl -fsSL "https://get.maestro.mobile.dev" | bash`. Check with
  `maestro --version`.
- **adb** (Android SDK platform-tools, installed with Android Studio). `adb devices` must list
  the phone or emulator as `device`.
- **A phone**: Settings > About phone > tap Build number 7 times; then Developer options >
  USB debugging on; plug it in and allow the computer. Xiaomi, Redmi and Oppo phones also need
  "USB debugging (Security settings)" / "Disable permission monitoring", or taps are ignored.
  **Or an emulator**: Android Studio > Device Manager > a Pixel with a recent Android image.
  The emulator's camera shows a virtual room, which is enough for the visit-photo flow.
- **The phone's language set to English**: the flows close pop-ups by their English text.
  (Messenger's own language can also be set under Chats > ⋮ > Language.)
- **A build with the test ids.** The flows find buttons by their `testID`, added in December
  2026. Either:
  - the app as the staff have it (the APK from the panel's install page) once the update with
    the test ids has reached the phone (Android updates the app's code by itself on launch), or
  - a build of your branch: `npm start` in one terminal, then
    `npx expo run:android --variant directDebug` in another. Debug builds load the code from your
    PC and never take the published updates. A debug build can't replace the release app (a
    different signing key): uninstall the app first, which signs the phone out of everything.

Both builds have the app id `com.dmworkspaceapp`, which every flow names.

## 2. Test accounts and chats (ask the IT admin)

Never write a real username or password in these files or in a commit: this repository is public.
The flows read them from variables given on the command line.

| Variable | What it is | Needed by |
| --- | --- | --- |
| `DURAR_E2E_USER`, `DURAR_E2E_PASSWORD` | An ERP test user whose Employee allows the app and Messenger (`custom_allow_app`, `custom_allow_chat_module`), and which is **not** under two-factor sign-in (no Two Factor Login role: Maestro can't read authenticator codes) | Every flow |
| `DURAR_E2E_CHAT` | The name of a Messenger group that only test accounts are in | `send-message.yaml` |
| `DURAR_E2E_APPROVAL_CHAT` | The name of an approval group the test user is in, with **no** approval rights in ERP (its cards then show no buttons) | `open-approval-card.yaml` |
| `DURAR_E2E_CALL_CHAT` | The name of the one-to-one chat with a second test user | `call.yaml` |

For `customer-visit-camera.yaml` the test user also needs the **Salesman** role or a Sales Person
record in ERP, or Customer Visit Photo is not in its menu.

An approval group shows real company documents. Add the test user only while you test, and keep
its password to yourself.

Chat names are matched as regular expressions, ignoring case: use plain names (letters, digits,
spaces) that find only that chat in the chat list's search.

## 3. Run

PowerShell, from the repository root (set the variables once per terminal):

```powershell
$env:DURAR_E2E_USER = '<test username>'
$env:DURAR_E2E_PASSWORD = '<test password>'
$e2e = @('-e', "DURAR_E2E_USER=$env:DURAR_E2E_USER", '-e', "DURAR_E2E_PASSWORD=$env:DURAR_E2E_PASSWORD")

maestro test @e2e .maestro/sign-in.yaml
maestro test @e2e -e "DURAR_E2E_CHAT=E2E test group" .maestro/send-message.yaml
maestro test @e2e -e "DURAR_E2E_APPROVAL_CHAT=<approval group>" .maestro/open-approval-card.yaml
maestro test @e2e -e "DURAR_E2E_CALL_CHAT=<second test user>" .maestro/call.yaml
maestro test @e2e .maestro/customer-visit-camera.yaml
```

bash / macOS:

```sh
export DURAR_E2E_USER='<test username>' DURAR_E2E_PASSWORD='<test password>'
maestro test -e DURAR_E2E_USER="$DURAR_E2E_USER" -e DURAR_E2E_PASSWORD="$DURAR_E2E_PASSWORD" .maestro/sign-in.yaml
```

`maestro test @e2e -e DURAR_E2E_CHAT=... -e DURAR_E2E_APPROVAL_CHAT=... -e DURAR_E2E_CALL_CHAT=... .maestro`
runs every flow. `--include-tags smoke` (or `messenger`, `approvals`, `call`, `sales`) runs some.
A flow whose variable is missing stops at its first step and says which check failed.

With more than one phone connected, pick one with `maestro --device <id from adb devices> test ...`.

## 4. When a flow fails

- Maestro prints the step that failed and keeps a screenshot and log of each run under
  `~/.maestro/tests/` (`%USERPROFILE%\.maestro\tests` on Windows).
- `maestro studio` opens a page that shows the screen and every element's id: use it to see
  what the app showed and to try a step again.
- Each flow restarts the app first. The app's sign-in page asks every time; Messenger keeps its
  own sign-in for 30 days, so the Messenger flows type the password only when it has signed
  out. To start from nothing:
  `adb shell pm clear com.dmworkspaceapp` (it also deletes the app's saved chats on that phone:
  not on a phone used for real work).
- The flows close the pop-ups that can show at any time (fingerprint offer, "Messenger isn't
  signed in", the call check, a new APK, a downloaded update). A new kind of pop-up goes in
  `.maestro/subflows/dismiss-prompts.yaml`.
- The camera, location, microphone and notification permissions are granted when the flow
  starts the app; `subflows/allow-permission.yaml` answers a dialog that still shows.

## 5. Test ids in the code

The flows use these `testID`s. Keep them when you change these screens; the Jest test
`__tests__/maestro-test-ids.test.ts` fails when a flow uses an id that is no longer in the code.
Built ids are checked with their real values: `menu-item-<page name>` against the page names in
`App.tsx`, `approval-chip-<popup>` against the card's chips (`DocPopup` in `documents.ts`) and
`tick-<state>` against the tick states (`ticks` in `format.ts`), so renaming a page breaks the test
too. A new built `testID` (one with `${...}` in it) must be added to `builtValues` in that test.
The same test fails if a flow taps an approval chip other than Items or Details.

| Screen | testIDs |
| --- | --- |
| Sign-in page (`src/components/Login.js`, `OtpPrompt.tsx`) | `login-username`, `login-password`, `login-submit`, `login-open-messenger`, `otp-code` |
| Menu (`src/components/AppShell.tsx`) | `menu-button`, `menu-item-<page name>` (for example `menu-item-CustomerVisit`), `chat-fab` |
| Messenger sign-in (`SignInScreen.tsx`) | `messenger-signin-username`, `messenger-signin-password`, `messenger-signin-submit` |
| Chat list (`ChatsScreen.tsx`) | `chats-search`, `chat-row` |
| Chat (`ChatScreen.tsx`, `Composer.tsx`, `Bubble.tsx`) | `chat-call-voice`, `chat-call-video`, `composer-input`, `composer-send`, `tick-pending`, `tick-failed`, `tick-sent`, `tick-delivered`, `tick-read` |
| Approval card (`DocumentCard.tsx`) | `approval-card`, `approval-chip-<popup>` (`items`, `details`, `history`, ...; flows may tap only `items` and `details`), `approval-popup`, `approval-popup-close` |
| Call screen (`calls.tsx`) | `call-end` |
| Visit photo (`CustomerVisitScreen.tsx`) | `visit-allow-camera`, `visit-shutter` |
| Pop-ups (`AppUpdatePrompt.tsx`, `SilentUpdateNotice.tsx`) | `update-later`, `ota-ok` |

iPhones are not covered: their builds come from the `ios/*` branches, which don't have these ids.
