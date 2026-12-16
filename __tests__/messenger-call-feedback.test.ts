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
    nativeTone: k => void log.push(`native tone ${k}`),
    nativeHaptic: k => void log.push(`native haptic ${k}`),
    play: k => void log.push(`wav ${k}`),
    vibrate: p => void log.push(`vibrate ${JSON.stringify(p)}`),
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

// "Are the sounds really there?" A tone's fate goes into the call's trail: the moments that
// matter always, a click only when it fails, so the panel can show each call's sounds played.
describe('sound proof', () => {
  const flush = () => new Promise(resolve => setImmediate(resolve));
  function proof(native: boolean, result: (kind: string) => Promise<string | undefined>) {
    const reports: string[] = [];
    const fb = createCallFeedback({
      os: 'android',
      native,
      nativeTone: k => result(k),
      nativeHaptic: () => {},
      play: k => result(k),
      vibrate: () => {},
      report: (kind, how, r) => void reports.push(`${kind} ${how} ${r}`),
    });
    return {fb, reports};
  }

  it('records the moments with their volume, and a click only when it fails', async () => {
    const {fb, reports} = proof(true, async k => (k === 'click' ? 'ok 3/7' : k === 'mute' ? 'volume 0/7' : 'ok 5/7'));
    fb.tone('connected');
    fb.tone('click');
    fb.tone('mute');
    fb.tone('ended');
    await flush();
    expect(reports).toEqual(['connected native ok 5/7', 'mute native volume 0/7', 'ended native ok 5/7']);
  });

  it('a WAV that never started is recorded as silent', async () => {
    const {fb, reports} = proof(false, async () => 'not playing');
    fb.tone('reconnecting');
    await flush();
    expect(reports).toEqual(['reconnecting wav not playing']);
  });

  it('a build without results (older Android, a throwing player) reports what it can', async () => {
    const {fb, reports} = proof(true, async () => undefined);
    fb.tone('connected');
    await flush();
    expect(reports).toEqual([]);
    const broken = createCallFeedback({
      os: 'android',
      native: false,
      nativeTone: () => {},
      nativeHaptic: () => {},
      play: () => {
        throw new Error('no audio');
      },
      vibrate: () => {},
      report: (kind, how, r) => void reports.push(`${kind} ${how} ${r}`),
    });
    broken.tone('ended');
    expect(reports).toEqual(['ended wav failed']);
  });
});

describe('ring-back timing', () => {
  it('native ring-back starts the moment Call is tapped, before the call audio is ready', () => {
    expect(shouldRingBack('outgoing', false, true)).toBe(true);
    expect(shouldRingBack('outgoing', false, false)).toBe(false); // older builds wait
    expect(shouldRingBack('active', true, true)).toBe(false);
  });
});
