import {afterEach, describe, expect, it} from '@jest/globals';

// app.config.js: the runtime silent updates go to. Builds with Messenger's SQLite store have their
// own (4), so an update from a commit without that code can't reach them; the same commit can
// still be published for the builds before (Android 2, iPhone 3), never for iOS runtime 2.
const appConfig = require('../app.config.js') as (ctx: {config: any}) => any;
const appJson = require('../app.json');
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
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});
const runtime = (config: any, platform: 'android' | 'ios') =>
  config[platform]?.runtimeVersion ?? config.runtimeVersion;

describe('app.config.js', () => {
  it('gives the builds with the SQLite store their own runtime, the same as the native files', () => {
    for (const k of ENV) delete process.env[k];
    const config = appConfig({config: appJson});
    expect(runtime(config, 'android')).toBe('4');
    expect(runtime(config, 'ios')).toBe('4');
    expect(nativeRuntime.android()).toBe('4');
    expect(nativeRuntime.ios()).toBe('4');
    expect(config).toEqual(appJson); // nothing else changes
  });

  it('publishes the same commit for the older builds when asked, one platform at a time', () => {
    for (const k of ENV) delete process.env[k];
    process.env.DURAR_ANDROID_RUNTIME = '2';
    let config = appConfig({config: appJson});
    expect([runtime(config, 'android'), runtime(config, 'ios')]).toEqual(['2', '4']);
    delete process.env.DURAR_ANDROID_RUNTIME;
    process.env.DURAR_IOS_RUNTIME = '3';
    config = appConfig({config: appJson});
    expect([runtime(config, 'android'), runtime(config, 'ios')]).toEqual(['4', '3']);
  });

  it('refuses any other runtime (iPhones on 2 get their updates from the ios/* branches)', () => {
    for (const k of ENV) delete process.env[k];
    process.env.DURAR_IOS_RUNTIME = '2';
    expect(() => appConfig({config: appJson})).toThrow(/DURAR_IOS_RUNTIME=2/);
    delete process.env.DURAR_IOS_RUNTIME;
    process.env.DURAR_ANDROID_RUNTIME = '3';
    expect(() => appConfig({config: appJson})).toThrow(/DURAR_ANDROID_RUNTIME=3/);
  });

  it('is ignored by builds, whose runtime is the native one', () => {
    for (const k of ENV) delete process.env[k];
    process.env.EAS_BUILD = 'true';
    process.env.DURAR_ANDROID_RUNTIME = '2';
    expect(runtime(appConfig({config: appJson}), 'android')).toBe('4');
  });
});
