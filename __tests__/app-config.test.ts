import {afterEach, beforeEach, describe, expect, it} from '@jest/globals';

// app.config.js: (1) adds the update number (src/release.json) to every published update's manifest; (2) the
// runtime silent updates go to. Builds with Messenger's SQLite store have their own (4), so an update from a commit
// without that code can't reach them; the same commit can still be published for the builds before (Android 2,
// iPhone 3), never for iOS runtime 2.
const appConfig = require('../app.config.js') as (ctx: {config: any}) => any;
const appJson = require('../app.json');
const release = require('../src/release.json');
const nativeRuntime = {
  android: () =>
    /<string name="expo_runtime_version">([^<]+)<\/string>/.exec(
      require('fs').readFileSync(require('path').join(__dirname, '../android/app/src/main/res/values/strings.xml'), 'utf8'),
    )?.[1],
  ios: () =>
    /<key>EXUpdatesRuntimeVersion<\/key>\s*<string>([^<]+)<\/string>/.exec(
      require('fs').readFileSync(require('path').join(__dirname, '../ios/Expo.plist'), 'utf8'),
    )?.[1],
};

const ENV = ['DURAR_ANDROID_RUNTIME', 'DURAR_IOS_RUNTIME', 'EAS_BUILD'] as const;
const saved = Object.fromEntries(ENV.map(k => [k, process.env[k]]));
beforeEach(() => {
  for (const k of ENV) delete process.env[k];
});
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});
const runtime = (config: any, platform: 'android' | 'ios') =>
  config[platform]?.runtimeVersion ?? config.runtimeVersion;
const withNumber = (config: any) => ({...config, extra: {...(config.extra || {}), updateNumber: release.updateNumber}});

describe('app.config.js: update number', () => {
  it('adds extra.updateNumber from src/release.json and changes nothing else', () => {
    const base = {
      name: 'App',
      runtimeVersion: '2',
      ios: {runtimeVersion: '3'},
      updates: {url: 'https://u.expo.dev/x'},
      plugins: ['expo-audio'],
      extra: {eas: {projectId: 'p'}},
    };
    const out = appConfig({config: JSON.parse(JSON.stringify(base))});
    expect(Number.isInteger(release.updateNumber)).toBe(true);
    expect(out).toEqual({...base, extra: {eas: {projectId: 'p'}, updateNumber: release.updateNumber}});
  });

  it('works without extra in app.json', () => {
    expect(appConfig({config: {name: 'App'}})).toEqual({name: 'App', extra: {updateNumber: release.updateNumber}});
  });
});

describe('app.config.js: runtime', () => {
  it('gives the builds with the SQLite store their own runtime, the same as the native files', () => {
    const config = appConfig({config: appJson});
    expect(runtime(config, 'android')).toBe('4');
    expect(runtime(config, 'ios')).toBe('4');
    expect(nativeRuntime.android()).toBe('4');
    expect(nativeRuntime.ios()).toBe('4');
    expect(config).toEqual(withNumber(appJson)); // nothing else changes
  });

  it('publishes the same commit for the older builds when asked, one platform at a time', () => {
    process.env.DURAR_ANDROID_RUNTIME = '2';
    let config = appConfig({config: appJson});
    expect([runtime(config, 'android'), runtime(config, 'ios')]).toEqual(['2', '4']);
    expect(config.extra.updateNumber).toBe(release.updateNumber);
    delete process.env.DURAR_ANDROID_RUNTIME;
    process.env.DURAR_IOS_RUNTIME = '3';
    config = appConfig({config: appJson});
    expect([runtime(config, 'android'), runtime(config, 'ios')]).toEqual(['4', '3']);
  });

  it('refuses any other runtime (iPhones on 2 get their updates from the ios/* branches)', () => {
    process.env.DURAR_IOS_RUNTIME = '2';
    expect(() => appConfig({config: appJson})).toThrow(/DURAR_IOS_RUNTIME=2/);
    delete process.env.DURAR_IOS_RUNTIME;
    process.env.DURAR_ANDROID_RUNTIME = '3';
    expect(() => appConfig({config: appJson})).toThrow(/DURAR_ANDROID_RUNTIME=3/);
  });

  it('is ignored by builds, whose runtime is the native one', () => {
    process.env.EAS_BUILD = 'true';
    process.env.DURAR_ANDROID_RUNTIME = '2';
    const config = appConfig({config: appJson});
    expect(runtime(config, 'android')).toBe('4');
    expect(config.extra.updateNumber).toBe(release.updateNumber);
  });
});
