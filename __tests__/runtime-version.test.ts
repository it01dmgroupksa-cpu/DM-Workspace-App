import {describe, expect, it} from '@jest/globals';
import {readFileSync} from 'fs';
import {join} from 'path';

// Silent updates reach a phone only when the update's runtime version (what `eas update`
// reads from app.json) is exactly the one built into the app. This is a bare project, so a
// build made on this PC (Android, Gradle) or with Xcode (iOS) takes it from the native files,
// not from app.json: the three places must always say the same, or a new build would never
// see the updates published for it.
//
// Policy (docs/handoff/IOS-NEXT-BUILD.md): fixed strings, not {"policy": "fingerprint"}, raised
// by hand when native code changes. And main never publishes for iOS runtime "2": that is the
// old App Store build (7adb1fa), whose updates came from the ios/* branches; main's JavaScript
// needs native code that build does not have.

const root = join(__dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

type Platform = 'android' | 'ios';
const app = JSON.parse(read('app.json'));
// Expo's rule: a platform's own runtimeVersion wins over the shared one.
const appRuntime = (platform: Platform): unknown =>
  app[platform]?.runtimeVersion ?? app.runtimeVersion;

function androidRuntime() {
  const strings = read('android/app/src/main/res/values/strings.xml');
  return /<string name="expo_runtime_version">([^<]*)<\/string>/.exec(strings)?.[1];
}
function iosRuntime(plist: string) {
  return /<key>EXUpdatesRuntimeVersion<\/key>\s*<string>([^<]*)<\/string>/.exec(read(plist))?.[1];
}

describe('runtime version', () => {
  it('is a fixed string on each platform, never a policy', () => {
    for (const platform of ['android', 'ios'] as const) {
      expect(typeof appRuntime(platform)).toBe('string');
      expect(appRuntime(platform)).toMatch(/^\d+$/);
    }
  });

  it('Android: the build reads the same value as app.json', () => {
    const manifest = read('android/app/src/main/AndroidManifest.xml');
    expect(manifest).toContain(
      'android:name="expo.modules.updates.EXPO_RUNTIME_VERSION" android:value="@string/expo_runtime_version"',
    );
    expect(androidRuntime()).toBe(appRuntime('android'));
  });

  it('iPhone: the bundled Expo.plist (and the spare copy) say the same as app.json', () => {
    const project = read('ios/DMWorkspaceApp.xcodeproj/project.pbxproj');
    // The app target copies ios/Expo.plist (path "Expo.plist" in the ios group).
    expect(project).toMatch(/Expo\.plist in Resources/);
    expect(iosRuntime('ios/Expo.plist')).toBe(appRuntime('ios'));
    expect(iosRuntime('ios/DMWorkspaceApp/Supporting/Expo.plist')).toBe(appRuntime('ios'));
  });

  it('main never targets the old App Store iPhones (runtime 2)', () => {
    expect(appRuntime('ios')).not.toBe('2');
  });
});
