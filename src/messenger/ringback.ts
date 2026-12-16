import {Platform} from 'react-native';
import {createAudioPlayer, setAudioModeAsync, type AudioPlayer} from 'expo-audio';

// The ring-back tone the caller hears while the other side rings (425 Hz, 1 s on, 3 s off).
// It used to be silent: it started at the same moment as the call's audio session, and
//  - on Android, expo-audio took audio focus for it, LiveKit then took focus for the call,
//    and expo-audio pauses every player when it loses focus;
//  - on iPhone, CallKit activating the call's audio interrupted it, and expo-audio pauses
//    its players on an interruption.
// So the call screen starts it once the call's audio is ready, Android lets it mix with the
// call instead of taking focus, and while it should be ringing it is started again if
// something paused it.

const TONE = require('./sounds/ringback.wav');

// Every tone keeps the audio session active when it stops. On iPhone, expo-audio otherwise
// deactivates the app's one shared audio session 0.1 s after a player pauses. Stopping the
// ring-back the moment the other side answered then shut down the call's microphone, and
// the other side heard nothing from the iPhone (2026-12-06). LiveKit owns the session.
export const TONE_OPTIONS = {keepAudioSessionActive: true} as const;
let player: AudioPlayer | null = null;
let watch: ReturnType<typeof setInterval> | null = null;

// `native`: Android 1.4+ plays the tone itself on the voice-call stream (CallFeedback.kt),
// which no audio session can silence, so it starts the moment Call is tapped instead of
// leaving the caller in silence until the server answers and the call's audio is ready.
export const shouldRingBack = (
  mode: string | undefined,
  audioReady: boolean,
  native = false,
) => mode === 'outgoing' && (native || audioReady);

// Called just before the call's audio session starts, never during a call: on Android,
// setAudioModeAsync also switches the phone out of call mode (MODE_NORMAL, speaker on), which
// LiveKit's own audio setup then puts right. iPhone's session belongs to CallKit and LiveKit.
export async function beforeCallAudio() {
  if (Platform.OS !== 'android') return;
  await setAudioModeAsync({interruptionMode: 'mixWithOthers', playsInSilentMode: true}).catch(() => {});
}

export function ringBack(on: boolean) {
  if (!on) {
    if (watch) clearInterval(watch);
    watch = null;
    try {
      player?.pause();
      player?.remove();
    } catch {
      /* already gone */
    }
    player = null;
    return;
  }
  if (player) return;
  try {
    player = createAudioPlayer(TONE, TONE_OPTIONS);
    player.loop = true;
    player.volume = 0.8;
    player.play();
    watch = setInterval(() => {
      try {
        if (player && !player.playing) player.play();
      } catch {
        /* the screen still says "Ringing…" */
      }
    }, 1000);
  } catch {
    player = null; // the screen still says "Ringing…"
  }
}

// Whether the WAV ring-back is really sounding (the call's trail, callTrail.ts).
export function ringBackPlaying() {
  try {
    return !!player?.playing;
  } catch {
    return false;
  }
}

// The busy tone (425 Hz, 0.5 s on, 0.5 s off, twice): the person called is on another
// call. Played once while the call screen says "Busy", before any call audio exists, so it
// mixes with whatever plays and sounds even with the ringer switch off.
const BUSY = require('./sounds/busy.wav');
let busyPlayer: AudioPlayer | null = null;
let busyTimer: ReturnType<typeof setTimeout> | null = null;
export function busyTone(on = true) {
  if (busyTimer) clearTimeout(busyTimer);
  busyTimer = null;
  try {
    busyPlayer?.pause();
    busyPlayer?.remove();
  } catch {
    /* already gone */
  }
  busyPlayer = null;
  if (!on) return;
  try {
    setAudioModeAsync({interruptionMode: 'mixWithOthers', playsInSilentMode: true}).catch(() => {});
    const player = createAudioPlayer(BUSY, TONE_OPTIONS);
    busyPlayer = player;
    player.volume = 0.8;
    player.play();
    busyTimer = setTimeout(() => {
      if (busyPlayer === player) busyTone(false);
    }, 2500);
  } catch {
    busyPlayer = null; // the screen still says "Busy"
  }
}
