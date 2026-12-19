# DM Workspace App

DM Workspace App is a cross-platform mobile application built with Expo SDK 57,
React Native 0.86, and React 19.

## Requirements

- Node.js `^20.19.4`, `^22.13.0`, `^24.3.0`, or `>=25`
- Android development: Android Studio, Android SDK, and a Java 17+ JDK
- iOS development: macOS, Xcode, and CocoaPods (iOS 16.4 or later)

## Install dependencies

```sh
npm ci
npx expo install --check
```

## Run the app

Start the Expo development-client server:

```sh
npm start
```

Build and run on a connected device or simulator:

```sh
npm run android
npm run ios
```

The iOS command must be run on macOS. Run `npm test -- --runInBand` for the Jest
suite and `npm run lint` for lint checks.

## Checks

Every pull request to `main` and every push to `main` runs `.github/workflows/ci.yml`:
`npm run typecheck`, `npx jest --ci` and `npx eslint .` (lint fails on errors; warnings are
only listed). The secret scan (`secret-scan.yml`) runs as well.

End-to-end flows for an Android phone or emulator (Maestro, run by hand, not in CI) are in
`.maestro/`; how to run them: [docs/E2E.md](docs/E2E.md).

This is one way to run your app — you can also run it directly from within Android Studio and Xcode respectively.

## Development notes

Now that you have successfully run the app, let's modify it.

1. Open `App.tsx` in your text editor of choice and edit some lines.
2. For **Android**: Press the <kbd>R</kbd> key twice or select **"Reload"** from the **Developer Menu** (<kbd>Ctrl</kbd> + <kbd>M</kbd> (on Window and Linux) or <kbd>Cmd ⌘</kbd> + <kbd>M</kbd> (on macOS)) to see your changes!

   For **iOS**: Hit <kbd>Cmd ⌘</kbd> + <kbd>R</kbd> in your iOS Simulator to reload the app and see your changes!

### Now what?

- If you want to add this new React Native code to an existing application, check out the [Integration guide](https://reactnative.dev/docs/integration-with-existing-apps).
- If you're curious to learn more about React Native, check out the [Introduction to React Native](https://reactnative.dev/docs/getting-started).

# Troubleshooting

If you can't get this to work, see the [Troubleshooting](https://reactnative.dev/docs/troubleshooting) page.

# Learn More

To learn more about React Native, take a look at the following resources:

- [React Native Website](https://reactnative.dev) - learn more about React Native.
- [Getting Started](https://reactnative.dev/docs/environment-setup) - an **overview** of React Native and how setup your environment.
- [Learn the Basics](https://reactnative.dev/docs/getting-started) - a **guided tour** of the React Native **basics**.
- [Blog](https://reactnative.dev/blog) - read the latest official React Native **Blog** posts.
- [`@facebook/react-native`](https://github.com/facebook/react-native) - the Open Source; GitHub **repository** for React Native.

## Publishing an update

Phones get JavaScript changes as silent EAS updates on the `production` channel. Publish them with
one command, which works the same in PowerShell and Git Bash:

```sh
node scripts/release.mjs --platform android --message "What changed" --dry-run
node scripts/release.mjs --platform android --message "What changed"
```

Log in to Expo once per PC first (`npx.cmd eas-cli login` in PowerShell, `npx eas-cli login` in Git Bash).
Run with `--dry-run` first: it does every check below and prints the plan and the announcement, but
commits, pushes and publishes nothing. `--skip-tests` skips the type check and Jest; use it only when they
already passed on the same commit.

The script refuses to publish unless:

1. The working tree is clean (untracked files count).
2. Android is on `main`; iOS is on an `ios/*` branch. iPhones run an older native build, so their updates
   come from an `ios/*` branch based on the live iOS update, never from `main`. Once the newer iOS build
   (runtime 3, from `main`) is in the App Store, its updates must publish from `main` too; the release
   refuses that today, so change `branchProblem` in `scripts/release-lib.js` first.
3. After `git fetch`, the branch is not behind GitHub. `main` must also not be ahead, because work reaches
   `main` through pull requests.
4. The live update for that platform and runtime version (from `eas-cli update:list` and `update:view`)
   was published from a commit that HEAD contains. Publishing from an older base has removed other
   people's work from phones before.
5. HEAD contains every commit in `scripts/release-required-commits.json`. Add a commit there, with the
   reason, when no future update may drop it.
6. The type check and Jest pass. The release leaves out `__tests__/release-script.test.js`, which tests this
   tool and takes minutes.

Then it fetches and checks again, and sets `updateNumber` in `src/release.json` to the next number: one
more than both the file's number and the live update's own `#<n>`, so a number is never used twice. If the
file is missing, it is created with one more than the live update's number (1 if the live update has no
number). It commits that as `Release #<n> (<platform>): <message>` and pushes that exact commit straight to
the branch, so the next release can find the live update's commit. Then it publishes with
`EAS_SKIP_AUTO_FINGERPRINT=1 eas-cli update --channel production --environment production --platform <p>
--message "#<n> <message>" --non-interactive`. Bundling uses one Metro worker (this PC has little free
memory), and `dist/` is removed afterwards. At the end it prints the update group id and an announcement
text to copy.

`eas update` bundles whatever is in the folder. Right before it starts, the release checks that HEAD is still
the release commit and the tree is still clean, and stops without publishing if not. It cannot stop another
session switching the branch while the bundle is being built; it checks again afterwards and prints a
WARNING if that happened. So publish from a dedicated worktree (`git worktree add`), not from a checkout
that other sessions use; the release prints a note when run from the repository's main checkout.

An `ios/*` branch has no copy of the script. From the iOS worktree, run `main`'s copy by its path; it
works on the repository of the current folder:

```sh
node <main checkout>/scripts/release.mjs --platform ios --message "What changed" --dry-run
```

If a push is refused, the release commit is undone and nothing is published. If `eas update` fails after
the push, the number is used up. Check `eas-cli update:list` and run the release again, which publishes
the next number.

## Android release signing

Release builds must use a private upload keystore. Do not commit the keystore or its passwords.
Set these properties in `~/.gradle/gradle.properties` or as environment variables:

```properties
MYAPP_UPLOAD_STORE_FILE=C:/secure/path/to/upload-key.keystore
MYAPP_UPLOAD_STORE_PASSWORD=your-store-password
MYAPP_UPLOAD_KEY_ALIAS=your-key-alias
MYAPP_UPLOAD_KEY_PASSWORD=your-key-password
```

Release builds fail with a clear error when signing is not configured. Debug builds continue
to use the standard Android debug key.
