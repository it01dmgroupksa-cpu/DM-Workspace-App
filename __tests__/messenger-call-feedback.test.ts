import {describe, expect, it, jest} from '@jest/globals';

// Calls had no sound or vibration for anything but the ring: Mute, Speaker, the other side
// picking up, the call ending, the connection dropping. The feedback module picks the phone's
// own tones (Android 1.4+) or small WAV files, and vibrates where the phone can do it well.

jest.mock('react-native', () => ({Platform: {OS: 'android'}, Vibration: {vibrate: jest.fn()}}));
jest.mock('expo-audio', () => ({createAudioPlayer: jest.fn(), setAudioModeAsync: jest.fn()}));
jest.mock('../src/messenger/nativeCalls', () => ({
  nativeCalls: {nativeFeedback: false, tone: jest.fn(), haptic: jest.fn()},
}));

import {createCallFeedback} from '../src/messenger/callFeedback';
import {shouldRingBack} from '../src/messenger/ringback';

function make(os: string, native: boolean) {
  const log: string[] = [];
  const fb = createCallFeedback({
    os,
    native,
    nativeTone: k => log.push(`native tone ${k}`),
    nativeHaptic: k => log.push(`native haptic ${k}`),
    play: k => log.push(`wav ${k}`),
    vibrate: p => log.push(`vibrate ${JSON.stringify(p)}`),
  });
  return {fb, log};
}

describe('call feedback', () => {
  it('Android 1.4+: tones and vibrations are native', () => {
    const {fb, log} = make('android', true);
    fb.tone('connected');
    fb.haptic('tick');
    expect(log).toEqual(['native tone connected', 'native haptic tick']);
  });

  it('older Android builds: WAV tones and pattern vibrations, button ticks included', () => {
    const {fb, log} = make('android', false);
    fb.tone('mute');
    fb.haptic('tick');
    fb.haptic('connected');
    expect(log).toEqual(['wav mute', 'vibrate [0,15]', 'vibrate [0,40,80,40]']);
  });

  it('iPhone: no buzz for a button tap, one buzz for what matters', () => {
    const {fb, log} = make('ios', false);
    fb.haptic('tick');
    fb.haptic('ended');
    expect(log).toEqual(['vibrate 400']);
  });

  it('a failing player never breaks the call', () => {
    const fb = createCallFeedback({
      os: 'android',
      native: false,
      nativeTone: () => {},
      nativeHaptic: () => {},
      play: () => {
        throw new Error('no audio');
      },
      vibrate: () => {
        throw new Error('no vibrator');
      },
    });
    expect(() => fb.tone('ended')).not.toThrow();
    expect(() => fb.haptic('ended')).not.toThrow();
  });
});

describe('ring-back timing', () => {
  it('native ring-back starts the moment Call is tapped, before the call audio is ready', () => {
    expect(shouldRingBack('outgoing', false, true)).toBe(true);
    expect(shouldRingBack('outgoing', false, false)).toBe(false); // older builds wait
    expect(shouldRingBack('active', true, true)).toBe(false);
  });
});
