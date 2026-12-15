import {Platform, Vibration} from 'react-native';
import {createAudioPlayer, type AudioPlayer} from 'expo-audio';
import {nativeCalls} from './nativeCalls';
import {TONE_OPTIONS} from './ringback';

// What a call sounds and feels like, as on a phone's own dialer:
//  - "connected": a short chime and a double tap when the other side picks up;
//  - "ended": three short beeps and one pulse when a call that was on ends;
//  - "reconnecting" / "reconnected": the connection dropped / came back;
//  - "mute" / "unmute": a low / high click with Mute; "click": Speaker, Camera, Flip.
// Android 1.4+ plays them natively on the voice-call stream (CallFeedback.kt), following the
// call's route and volume. Older builds and iPhones play small WAV files instead. Vibration:
// Android always (button ticks too); iPhone has no light haptics without a native module,
// so only the moments that matter (connected, ended, connection lost) buzz there.

export type Tone =
  | 'connected'
  | 'ended'
  | 'reconnecting'
  | 'reconnected'
  | 'mute'
  | 'unmute'
  | 'click';
export type Haptic = 'tick' | 'connected' | 'ended' | 'warning';

const FILES: Record<Tone, number> = {
  connected: require('./sounds/connected.wav'),
  ended: require('./sounds/ended.wav'),
  reconnecting: require('./sounds/reconnecting.wav'),
  reconnected: require('./sounds/reconnected.wav'),
  mute: require('./sounds/mute.wav'),
  unmute: require('./sounds/unmute.wav'),
  click: require('./sounds/click.wav'),
};

// Android's RN Vibration: a pattern (ms off, on, off, on…).
const PATTERNS: Record<Haptic, number[]> = {
  tick: [0, 15],
  connected: [0, 40, 80, 40],
  ended: [0, 120],
  warning: [0, 80, 120, 80, 120, 80],
};

type Deps = {
  os: string;
  native: boolean;
  nativeTone(kind: Tone): void;
  nativeHaptic(kind: Haptic): void;
  play(kind: Tone): void;
  vibrate(pattern: number[] | number): void;
};

export function createCallFeedback(d: Deps) {
  return {
    tone(kind: Tone) {
      if (d.native) return d.nativeTone(kind);
      try {
        d.play(kind);
      } catch {
        /* a tone is a nicety; the screen still says what happened */
      }
    },
    haptic(kind: Haptic) {
      if (d.native) return d.nativeHaptic(kind);
      try {
        if (d.os === 'android') d.vibrate(PATTERNS[kind]);
        // iPhone: one fixed buzz, too heavy for a button; kept for the moments that matter.
        else if (d.os === 'ios' && kind !== 'tick') d.vibrate(400);
      } catch {
        /* no vibrator */
      }
    },
  };
}

// One player per tone, made when first used; a tone played again restarts.
const players = new Map<Tone, AudioPlayer>();
function play(kind: Tone) {
  let p = players.get(kind);
  if (!p) {
    p = createAudioPlayer(FILES[kind], TONE_OPTIONS);
    p.volume = kind === 'click' || kind === 'mute' || kind === 'unmute' ? 0.5 : 0.8;
    players.set(kind, p);
  }
  p.seekTo(0).catch(() => {});
  p.play();
}

export const callFeedback = createCallFeedback({
  os: Platform.OS,
  native: nativeCalls.nativeFeedback,
  nativeTone: kind => nativeCalls.tone(kind),
  nativeHaptic: kind => nativeCalls.haptic(kind),
  play,
  vibrate: pattern => Vibration.vibrate(pattern),
});

// The moments of a call, each with its sound and vibration.
export const feel = {
  connected: () => {
    callFeedback.tone('connected');
    callFeedback.haptic('connected');
  },
  ended: () => {
    callFeedback.tone('ended');
    callFeedback.haptic('ended');
  },
  lost: () => {
    callFeedback.tone('reconnecting');
    callFeedback.haptic('warning');
  },
  back: () => callFeedback.tone('reconnected'),
  mute: (muted: boolean) => {
    callFeedback.tone(muted ? 'mute' : 'unmute');
    callFeedback.haptic('tick');
  },
  tap: () => {
    callFeedback.tone('click');
    callFeedback.haptic('tick');
  },
  // Answer, Decline: a tick only (the screen changes at once).
  press: () => callFeedback.haptic('tick'),
};
