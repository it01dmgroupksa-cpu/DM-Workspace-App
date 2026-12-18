// Expo's app config: app.json as it is, plus one switch for publishing silent updates (EAS Update).
//
// An update reaches only the builds of its runtime: runtimeVersion in app.json, which the builds
// carry in android/app/src/main/res/values/strings.xml and ios/Expo.plist. Runtime 4 is the first
// build with Messenger's own chat store (src/messenger/kvStore.ts, expo-sqlite) and DmDiagnostics.
// An update from a commit without that code must never reach those phones: it would read an empty
// AsyncStorage, so unsent messages and drafts would stay hidden (and unsent) until a newer update.
// With a runtime of their own nothing can send them one, a rollback included: every older commit
// says 2 (Android) or 3 (iPhone).
//
// This JavaScript still runs on the builds before (it checks for each native module they lack), so
// while phones still run them, publish each update a second time, from the same commit, for them:
//   DURAR_ANDROID_RUNTIME=2 npx eas-cli update --platform android ...   (APKs up to 1.4)
//   DURAR_IOS_RUNTIME=3 npx eas-cli update --platform ios ...           (an iPhone build of runtime 3)
// Only those values: iPhones on runtime 2 get their updates from the ios/* branches, never from
// here. Builds ignore it (EAS_BUILD): their runtime is the native one above.
const OLDER = {
  android: {env: 'DURAR_ANDROID_RUNTIME', allowed: ['2']},
  ios: {env: 'DURAR_IOS_RUNTIME', allowed: ['3']},
};

module.exports = ({config}) => {
  if (process.env.EAS_BUILD) return config;
  let out = config;
  for (const [platform, {env, allowed}] of Object.entries(OLDER)) {
    const value = process.env[env];
    if (!value) continue;
    if (!allowed.includes(value))
      throw new Error(
        `${env}=${value}: only ${allowed.join(' or ')} (an older ${platform} build this JavaScript runs on)`,
      );
    out = {...out, [platform]: {...out[platform], runtimeVersion: value}};
  }
  return out;
};
