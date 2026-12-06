import {afterAll, beforeEach, describe, expect, it, jest} from '@jest/globals';

// Voice notes play in one app-wide player (voice.ts): playback outlives the bubble, a run of
// notes plays in a row, the first play tells the panel (the sender's blue microphone), an
// expired link is retried once with a fresh one, and a call pauses what is playing.

const mockPlayers: any[] = [];
const mockSetMode = jest.fn(async (_mode: any) => {});
const mockRelay = jest.fn(async (_op: string, _data?: any): Promise<any> => ({ok: true}));
const mockProximity = jest.fn();
const mockAlert = jest.fn();
jest.mock('react-native', () => ({
  Platform: {OS: 'android'},
  Alert: {alert: (...args: any[]) => mockAlert(...args)},
}));
jest.mock('expo-audio', () => ({
  createAudioPlayer: jest.fn((source: any) => {
    const p: any = {source, playing: false, duration: 0, listeners: [] as any[]};
    p.addListener = jest.fn((_event: string, fn: any) => p.listeners.push(fn));
    p.status = (s: any) =>
      p.listeners.forEach((fn: any) =>
        fn({currentTime: 0, duration: 0, playing: false, isLoaded: true, isBuffering: false, didJustFinish: false, error: null, ...s}),
      );
    p.play = jest.fn(() => (p.playing = true));
    p.pause = jest.fn(() => (p.playing = false));
    p.remove = jest.fn(() => (p.removed = true));
    p.seekTo = jest.fn(async () => {});
    p.setPlaybackRate = jest.fn();
    mockPlayers.push(p);
    return p;
  }),
  setAudioModeAsync: (mode: any) => mockSetMode(mode),
}));
jest.mock('../src/messenger/api', () => ({
  relay: (op: string, data?: any) => mockRelay(op, data),
}));
jest.mock('../src/messenger/nativeCalls', () => ({
  nativeCalls: {setProximity: (on: boolean) => mockProximity(on)},
}));

import * as voice from '../src/messenger/voice';
import type {Message} from '../src/messenger/types';

const ME = 'me@dm.sa';
const note = (id: string, extra: Partial<Message> = {}): Message => ({
  id,
  conversationId: 'c1',
  sender: 'ann@dm.sa',
  kind: 'voice',
  body: '',
  createdAt: '2026-12-05T10:00:00Z',
  reactions: [],
  file: {name: 'voice.m4a', size: 1000, url: `https://panel/${id}`},
  played: [],
  ...extra,
});
const flush = () => new Promise(resolve => setImmediate(resolve));

let list: Message[] = [];
const received: Message[] = [];
let detach = () => {};
beforeEach(async () => {
  detach();
  await flush();
  mockPlayers.length = 0;
  mockSetMode.mockClear();
  mockRelay.mockClear();
  mockProximity.mockClear();
  mockAlert.mockClear();
  received.length = 0;
  list = [note('a'), note('b'), note('c', {sender: ME}), {...note('t'), kind: 'text'}, note('d')];
  detach = voice.attachVoice({
    me: ME,
    thread: () => ({list}),
    receive: m => {
      received.push(m);
      list = list.map(x => (x.id === m.id ? m : x));
    },
  });
  voice.setInCall(false);
});
afterAll(() => detach());

describe('what a voice note shows', () => {
  it('the next note plays only when it comes right after, and a run stops at anything else', () => {
    expect(voice.nextNote(list, 'a')?.id).toBe('b');
    expect(voice.nextNote(list, 'c')).toBeNull(); // a text message comes next
    expect(voice.nextNote(list, 'd')).toBeNull(); // the last one
    expect(voice.nextNote([note('a'), note('b', {pending: true})], 'a')).toBeNull();
  });

  it('my microphone turns blue once the other person played it; in a group, once everyone has', () => {
    const mine = note('m', {sender: ME, played: [{user: 'ann@dm.sa', at: 'x'}]});
    expect(voice.playedByOthers(mine, ME, 2)).toBe(true);
    expect(voice.playedByOthers(mine, ME, 3)).toBe(false);
    expect(voice.playedByOthers({...mine, played: []}, ME, 2)).toBe(false);
    // An older note or panel doesn't say: nothing either way.
    expect(voice.playedByOthers({...mine, played: undefined}, ME, 2)).toBeNull();
  });

  it("someone else's note I haven't played shows a dot; mine and older notes don't", () => {
    expect(voice.unplayed(note('a'), ME)).toBe(true);
    expect(voice.unplayed(note('a', {played: [{user: ME, at: 'x'}]}), ME)).toBe(false);
    expect(voice.unplayed(note('a', {sender: ME}), ME)).toBe(false);
    expect(voice.unplayed(note('a', {played: undefined}), ME)).toBe(false);
  });

  it('measures older notes one at a time and remembers their length', async () => {
    jest.useFakeTimers();
    try {
      voice.measure(note('x'));
      voice.measure(note('y'));
      expect(mockPlayers.map(p => p.source.uri)).toEqual(['https://panel/x']);
      mockPlayers[0].duration = 7;
      jest.advanceTimersByTime(300);
      for (let i = 0; i < 5; i++) await Promise.resolve();
      expect(voice.durationOf(note('x'))).toBe(7);
      expect(mockPlayers[0].removed).toBe(true);
      expect(mockPlayers.map(p => p.source.uri)).toEqual(['https://panel/x', 'https://panel/y']);
      // Known now: not measured again.
      voice.measure(note('x'));
      jest.advanceTimersByTime(9000); // y never loads: given up
      for (let i = 0; i < 5; i++) await Promise.resolve();
      expect(mockPlayers).toHaveLength(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows the length the panel sent, else one measured before', () => {
    expect(voice.durationOf(note('x', {file: {name: 'v', size: 1, duration: 12}}))).toBe(12);
    expect(voice.durationOf(note('y'))).toBe(0);
  });
});

describe('the app-wide voice player', () => {
  it('plays on the speaker and tells the panel once that I played it', async () => {
    voice.toggle(list[0]);
    await flush();
    expect(mockPlayers).toHaveLength(1);
    expect(mockPlayers[0].play).toHaveBeenCalled();
    expect(mockSetMode).toHaveBeenCalledWith(expect.objectContaining({shouldRouteThroughEarpiece: false}));
    expect(received[0].played?.map(p => p.user)).toEqual([ME]);
    expect(mockRelay).toHaveBeenCalledWith('messages.played', {messageId: 'a'});
    // Paused and played again: no second call.
    voice.pause();
    await voice.resume();
    await flush();
    expect(mockRelay).toHaveBeenCalledTimes(1);
  });

  it("never tells the panel about my own notes, or older notes it doesn't track", async () => {
    voice.toggle(list[2]);
    await flush();
    voice.toggle(note('old', {played: undefined}));
    await flush();
    expect(mockRelay).not.toHaveBeenCalled();
  });

  it('plays the next voice note when one ends, and stops at the end of the run', async () => {
    voice.toggle(list[0]);
    await flush();
    mockPlayers[0].status({didJustFinish: true});
    await flush();
    expect(mockPlayers).toHaveLength(2);
    expect(mockPlayers[1].source.uri).toBe('https://panel/b');
    expect(mockPlayers[0].removed).toBe(true);
    mockPlayers[1].status({didJustFinish: true});
    await flush();
    expect(mockPlayers[2].source.uri).toBe('https://panel/c');
    mockPlayers[2].status({didJustFinish: true});
    await flush();
    expect(mockPlayers).toHaveLength(3); // a text message came next
  });

  it('retries an expired link once with a fresh one, from where it was', async () => {
    mockRelay.mockImplementation(async (op: string) =>
      op === 'messages.list'
        ? {messages: [note('a', {file: {name: 'voice.m4a', size: 1000, url: 'https://panel/a?fresh'}})]}
        : {ok: true},
    );
    voice.toggle(list[0]);
    await flush();
    mockPlayers[0].status({playing: true, currentTime: 3});
    mockPlayers[0].status({error: 'HTTP 403'});
    await flush();
    await flush();
    expect(mockPlayers[1].source.uri).toBe('https://panel/a?fresh');
    expect(mockPlayers[1].seekTo).toHaveBeenCalledWith(3);
    mockPlayers[1].status({error: 'HTTP 403'});
    await flush();
    expect(mockPlayers).toHaveLength(2); // only once
    mockRelay.mockImplementation(async () => ({ok: true}));
  });

  it("pauses for a call, and plays during one through the call's audio", async () => {
    voice.toggle(list[0]);
    await flush();
    voice.setInCall(true);
    expect(mockPlayers[0].pause).toHaveBeenCalled();
    mockSetMode.mockClear();
    voice.toggle(list[1]);
    await flush();
    expect(mockAlert).not.toHaveBeenCalled();
    // The call owns the audio settings: a note during a call leaves them alone.
    expect(mockSetMode).not.toHaveBeenCalled();
    expect(mockPlayers).toHaveLength(2);
    expect(mockPlayers[1].play).toHaveBeenCalled();
  });

  it('the earpiece darkens the screen at the ear (Android) and is undone when it stops', async () => {
    voice.toggle(list[0]);
    await flush();
    voice.setEarpiece(true);
    await flush();
    expect(mockProximity).toHaveBeenLastCalledWith(true);
    expect(mockSetMode).toHaveBeenLastCalledWith(expect.objectContaining({shouldRouteThroughEarpiece: true}));
    await voice.close();
    expect(mockProximity).toHaveBeenLastCalledWith(false);
    expect(mockSetMode).toHaveBeenLastCalledWith(expect.objectContaining({shouldRouteThroughEarpiece: false}));
  });

  it('keeps a played note to tell the panel later when offline', async () => {
    mockRelay.mockImplementationOnce(async () => {
      throw Object.assign(new Error('Network request failed'), {status: 0});
    });
    voice.toggle(list[1]);
    await flush();
    await flush();
    expect(mockRelay).toHaveBeenCalledTimes(1);
    const AsyncStorage = require('@react-native-async-storage/async-storage');
    expect(JSON.parse(await AsyncStorage.getItem(`messenger.voicePlayed.${ME}`))).toEqual(['b']);
  });
});
