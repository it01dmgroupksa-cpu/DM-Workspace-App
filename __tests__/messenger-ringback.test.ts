import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';

// The caller's ring-back tone. It was silent: started at the same moment as the call's audio
// session, it lost Android's audio focus (expo-audio then pauses every player) and, on iPhone,
// was interrupted when CallKit activated the call's audio.

const mockPlayers: any[] = [];
const mockSetMode = jest.fn(async (_mode: any) => {});
const mockPlatform = {OS: 'android'};
jest.mock('react-native', () => ({
  get Platform() {
    return mockPlatform;
  },
}));
jest.mock('expo-audio', () => ({
  createAudioPlayer: jest.fn((_source: any, options?: any) => {
    const p: any = {playing: false, loop: false, volume: 1, removed: false, options};
    p.play = jest.fn(() => (p.playing = true));
    p.pause = jest.fn(() => (p.playing = false));
    p.remove = jest.fn(() => (p.removed = true));
    mockPlayers.push(p);
    return p;
  }),
  setAudioModeAsync: (mode: any) => mockSetMode(mode),
}));

import {beforeCallAudio, busyTone, ringBack, shouldRingBack} from '../src/messenger/ringback';

beforeEach(() => {
  jest.useFakeTimers();
  mockPlayers.length = 0;
  mockSetMode.mockClear();
});
afterEach(() => {
  ringBack(false);
  jest.useRealTimers();
});

describe('ring-back tone', () => {
  it('rings only while I call and the call audio is ready', () => {
    expect(shouldRingBack('outgoing', true)).toBe(true);
    expect(shouldRingBack('outgoing', false)).toBe(false);
    expect(shouldRingBack('connecting', true)).toBe(false);
    expect(shouldRingBack('incoming', true)).toBe(false);
    expect(shouldRingBack(undefined, true)).toBe(false);
  });

  it('plays the tone on a loop, once, and stops and frees it', () => {
    ringBack(true);
    ringBack(true);
    expect(mockPlayers).toHaveLength(1);
    const p = mockPlayers[0];
    expect(p.loop).toBe(true);
    expect(p.play).toHaveBeenCalledTimes(1);
    ringBack(false);
    expect(p.pause).toHaveBeenCalled();
    expect(p.removed).toBe(true);
  });

  it('starts the tone again when something pauses it while still ringing (CallKit taking the audio)', () => {
    ringBack(true);
    const p = mockPlayers[0];
    p.playing = false; // interrupted
    jest.advanceTimersByTime(1100);
    expect(p.play).toHaveBeenCalledTimes(2);
    ringBack(false);
    p.play.mockClear();
    jest.advanceTimersByTime(5000);
    expect(p.play).not.toHaveBeenCalled();
  });

  it('on Android, lets the tone mix with the call instead of taking audio focus', async () => {
    mockPlatform.OS = 'android';
    await beforeCallAudio();
    expect(mockSetMode).toHaveBeenCalledWith(expect.objectContaining({interruptionMode: 'mixWithOthers'}));
  });

  it('on iPhone, leaves the audio session to CallKit and LiveKit', async () => {
    mockPlatform.OS = 'ios';
    await beforeCallAudio();
    expect(mockSetMode).not.toHaveBeenCalled();
    mockPlatform.OS = 'android';
  });

  it('plays the busy tone once (no loop), even with the ringer off, and frees it after', () => {
    busyTone();
    expect(mockPlayers).toHaveLength(1);
    const p = mockPlayers[0];
    expect(p.loop).toBe(false);
    expect(p.play).toHaveBeenCalledTimes(1);
    expect(mockSetMode).toHaveBeenCalledWith(expect.objectContaining({playsInSilentMode: true}));
    jest.advanceTimersByTime(2600);
    expect(p.removed).toBe(true);
    // A new call stops one still sounding.
    busyTone();
    busyTone(false);
    expect(mockPlayers[1].removed).toBe(true);
  });

  it("never ends the call's audio session when a tone stops (iPhone caller was unheard)", () => {
    // On iPhone, expo-audio deactivates the shared audio session when a player pauses,
    // unless it keeps it active. Stopping the ring-back as the other side answers then
    // shut down the call's microphone: the other side heard nothing.
    ringBack(true);
    busyTone();
    for (const p of mockPlayers) expect(p.options).toEqual(expect.objectContaining({keepAudioSessionActive: true}));
    busyTone(false);
  });

  it('never throws when the player cannot be made', () => {
    const audio = jest.requireMock('expo-audio') as any;
    audio.createAudioPlayer.mockImplementationOnce(() => {
      throw new Error('no audio');
    });
    expect(() => ringBack(true)).not.toThrow();
    ringBack(false);
  });
});
