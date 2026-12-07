import {afterEach, describe, expect, it, jest} from '@jest/globals';

// Android builds from versionCode 4 (DmCallsModule.kt): the encrypted chat cache (box.ts),
// mute and hold from Telecom, and raise to listen. Older builds lack each method, and then
// everything carries on as before.

afterEach(() => {
  jest.resetModules();
});

function loadNative(dmCalls: Record<string, unknown> | undefined, then?: () => void) {
  let mod!: typeof import('../src/messenger/nativeCalls');
  let rn!: typeof import('react-native');
  jest.isolateModules(() => {
    rn = require('react-native');
    rn.Platform.OS = 'android';
    (rn.NativeModules as any).DmCalls = dmCalls;
    jest.doMock('../src/messenger/callKit', () => ({
      callKit: {
        available: false,
        canSeal: false,
        onMute: () => () => {},
        onHold: () => () => {},
        setMuted: () => {},
        setClockOffset: () => {},
        setProximity: () => {},
      },
    }));
    mod = require('../src/messenger/nativeCalls');
    then?.();
  });
  return {mod, rn};
}

describe('Android build 4 detection', () => {
  it('is off for an older build and on when its methods exist', () => {
    expect(loadNative({setSpeaker: () => {}}).mod.androidBuild4).toBe(false);
    expect(loadNative({setClockOffset: () => {}}).mod.androidBuild4).toBe(true);
  });
});

describe('mute and hold from a headset, car or "Hold & Accept"', () => {
  it('reads "<callId>:1" events and stops listening', () => {
    const {mod, rn} = loadNative({setClockOffset: () => {}});
    const muted: [string, boolean][] = [];
    const held: [string, boolean][] = [];
    const stopMute = mod.nativeCalls.onMute((id, on) => muted.push([id, on]));
    const stopHold = mod.nativeCalls.onHold((id, on) => held.push([id, on]));
    rn.DeviceEventEmitter.emit('DmCallsMute', 'call-1:1');
    rn.DeviceEventEmitter.emit('DmCallsHold', 'call-1:1');
    rn.DeviceEventEmitter.emit('DmCallsHold', 'call-1:0');
    rn.DeviceEventEmitter.emit('DmCallsMute', 'garbage');
    stopMute();
    stopHold();
    rn.DeviceEventEmitter.emit('DmCallsMute', 'call-1:0');
    expect(muted).toEqual([['call-1', true]]);
    expect(held).toEqual([
      ['call-1', true],
      ['call-1', false],
    ]);
  });
});

describe('raise to listen on Android', () => {
  it('watches the sensor only on builds that have it', () => {
    expect(loadNative({setSpeaker: () => {}}).mod.nativeCalls.onProximity).toBeUndefined();
    const watch = jest.fn();
    const {mod, rn} = loadNative({watchProximity: watch});
    const seen: boolean[] = [];
    const stop = mod.nativeCalls.onProximity!(near => seen.push(near));
    mod.nativeCalls.watchProximity(true);
    rn.DeviceEventEmitter.emit('DmCallsProximity', '1');
    rn.DeviceEventEmitter.emit('DmCallsProximity', '0');
    stop();
    expect(watch).toHaveBeenCalledWith(true);
    expect(seen).toEqual([true, false]);
  });
});

describe('the encrypted chat cache (box.ts) on Android', () => {
  function loadBox(dmCalls: Record<string, unknown> | undefined) {
    let box!: typeof import('../src/messenger/box');
    loadNative(dmCalls, () => {
      box = require('../src/messenger/box');
      // box.ts finds the native side on first use: do that here, in this module registry.
      void box.unseal(null);
    });
    return box;
  }

  it('seals and opens through the Keystore', async () => {
    const box = loadBox({
      sealText: async (t: string) => 'dmbox1:' + t.split('').reverse().join(''),
      openText: async (s: string) =>
        s.startsWith('dmbox1:') ? s.slice(7).split('').reverse().join('') : s,
    });
    const sealed = await box.seal('{"a":1}');
    expect(sealed).toBe('dmbox1:}1:"a"{');
    expect(await box.unseal(sealed)).toBe('{"a":1}');
    expect(await box.unseal('{"old":true}')).toBe('{"old":true}'); // saved before encryption
    expect(await box.unseal(null)).toBeNull();
  });

  it('stores plain text when the Keystore fails or the build has none', async () => {
    const failing = loadBox({sealText: async () => null, openText: async () => null});
    expect(await failing.seal('x')).toBe('x');
    const old = loadBox({setSpeaker: () => {}});
    expect(await old.seal('x')).toBe('x');
    expect(await old.unseal('x')).toBe('x');
  });
});
