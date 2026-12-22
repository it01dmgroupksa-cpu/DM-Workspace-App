import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  AppState,
  FlatList,
  Linking,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  Vibration,
  View,
  useWindowDimensions,
} from 'react-native';
import {SafeAreaView, useSafeAreaInsets} from 'react-native-safe-area-context';
import {Ionicons} from '@expo/vector-icons';
import {activateKeepAwakeAsync, deactivateKeepAwake} from 'expo-keep-awake';
import {
  createAudioPlayer,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  type AudioPlayer,
} from 'expo-audio';
import * as ImagePicker from 'expo-image-picker';
import {
  beforeCallAudio,
  busyTone,
  ringBack,
  ringBackPlaying,
  shouldRingBack,
  TONE_OPTIONS,
} from './ringback';
import {
  OUTCOME_MS,
  outgoingEnd,
  stillRinging,
  waitingAfter,
  type Outcome,
  type Waiting,
} from './callWaiting';
import {setInCall as setVoiceInCall} from './voice';
import {
  AudioSession,
  LiveKitRoom,
  VideoTrack,
  isTrackReference,
  useLocalParticipant,
  useParticipants,
  useRemoteParticipants,
  useRoomContext,
  useSpeakingParticipants,
  useTracks,
} from '@livekit/react-native';
import {
  Room,
  Track,
  TrackEvent,
  VideoPresets,
  type LocalVideoTrack,
  type RoomOptions,
} from 'livekit-client';
import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import {relay} from './api';
import {backoff, transient} from './outbox';
import {setCallActive} from './callActive';
import {useKeyboardClosed} from './keyboardClosed';
import {BRAND, RING_SECONDS} from './config';
import {clock, convTitle, groupCaller, personOf} from './format';
import {useMaybeMessenger} from './store';
import {dismissCallNotifications} from './notify';
import {nativeCalls, onNativeHangUp, usePictureInPicture} from './nativeCalls';
import {createNativeCallGuard} from './nativeCallGuard';
import {feel, setToneReporter} from './callFeedback';
import {trail} from './callTrail';
import {callStart, createStatsSampler, summarize} from './callStats';
import {diagnostics} from './diagnostics';
import {callKit, type AudioRoute} from './callKit';
import {thisDevice} from './device';
import {reportEvent} from './telemetry';
import type {Call} from './types';
import {Avatar} from './components/Avatar';
import {dirStyle, isRTL, t, type StringKey} from './i18n';

type Mode = 'outgoing' | 'incoming' | 'connecting' | 'active';
type Session = {
  key: number;
  call: Call | null;
  conversationId: string;
  mode: Mode;
  video: boolean;
  url?: string;
  token?: string;
  answeredAt?: number;
  minimized?: boolean;
  // Someone else started it (Android's Telecom needs the direction).
  incoming?: boolean;
  // Who is calling, from the call alert: shown until Messenger has the conversation.
  title?: string;
  // The call is over: "No answer", "Declined" or "Busy" (an outgoing call that never
  // connected), or why it ended ("The call dropped…"). It shows on the call screen for a
  // moment with Call again and Close, then the screen closes by itself.
  outcome?: Ending;
  // A Wave call: this employee's office extension rings (their desk phone and Wave app),
  // dialled by the panel into a room of its own; id is that call's (calls.leave hangs it up).
  wave?: {id?: string; user: string; extension: string};
};
// The id a call is known by on this phone (its record, CallKit, Android Telecom).
const sessionId = (s: Session | null | undefined) => s?.call?.id ?? s?.wave?.id ?? null;
// A Wave call's phone side has answered when its SIP status turns "active".
const phoneAnswered = (p: {attributes?: Record<string, string>}) =>
  p.attributes?.['sip.callStatus'] === 'active';
type Ending = Outcome | {note: string};
// How long an ended call's screen stays (Call again, Close) before it closes by itself.
const END_MS = 4000;
// An answered call's end screen asks how it was: long enough to answer.
const RATE_MS = 8000;
type CallsApi = {
  start: (conversationId: string, video: boolean) => void;
  // Wave: ring this employee's office extension. conversationId: the chat it was started from.
  startWave: (conversationId: string, user: string, extension: string) => void;
  // answer: pressed Answer on a ringing call (refused if answered on another device).
  join: (call: Call, video: boolean, answer?: boolean, title?: string) => void;
  // A call known to be ringing for me (the call alert was tapped): show it now, as if the
  // live stream had just brought it, without waiting for Messenger to catch up.
  present: (call: Call) => void;
  current: Session | null;
};
const Context = createContext<CallsApi | null>(null);
export const useCalls = () => useContext(Context)!;
let keys = 0;

// Video at the best the camera and the connection allow: the camera at up to 1080p and
// 30 fps, sent with 720p and 360p copies so a weak connection or a small window gets a
// smaller one instead of a frozen picture (LiveKit picks per viewer).
// On mobile data the camera stays at 720p and at most 1.2 Mbps (with a 360p copy): the
// picture is still sharp on a phone, and a call costs a third of the data and battery.
const CAMERA_HD = {resolution: VideoPresets.h1080.resolution};
const CAMERA_SD = {resolution: VideoPresets.h720.resolution};
let onCellular = false;
// The network the phone is on (wifi, cellular…), for the call's quality summary (callStats.ts).
let networkType: string | null = null;
NetInfo.addEventListener(state => {
  onCellular = state.type === 'cellular';
  networkType = state.type ?? null;
});
// The camera of the call in progress (set when its room is made; a camera flip keeps it).
let CAMERA = CAMERA_HD;
function roomOptions(cellular: boolean): RoomOptions {
  return {
    adaptiveStream: {pixelDensity: 'screen'},
    dynacast: true,
    videoCaptureDefaults: cellular ? CAMERA_SD : CAMERA_HD,
    publishDefaults: cellular
      ? {
          videoEncoding: {maxBitrate: 1_200_000, maxFramerate: 24},
          videoSimulcastLayers: [VideoPresets.h360],
        }
      : {
          videoEncoding: {maxBitrate: 3_500_000, maxFramerate: 30},
          videoSimulcastLayers: [VideoPresets.h360, VideoPresets.h720],
        },
  };
}

// "Touch up" (skin smoothing) on video calls: off until the person switches it on (nobody's
// face is filtered without them knowing); the choice is kept for the next call.
const TOUCH_UP_KEY = 'dm.call.touchUp';
let touchUpChoice = false;
AsyncStorage.getItem(TOUCH_UP_KEY)
  .then(v => {
    if (v != null) touchUpChoice = v === '1';
  })
  .catch(() => {});

// Which call the phone's own machinery (ongoing-call service, Telecom, CallKit) holds, so a
// call the screen lost never leaves "Ongoing voice call" stuck (nativeCallGuard.ts).
const nativeGuard = createNativeCallGuard(AsyncStorage, id => nativeCalls.ended(id));

// The LiveKit server last used (it rarely changes). A call that starts ringing, or one being
// placed, warms the connection to it (DNS, TLS) while the server is still answering, so the
// call connects sooner after Answer.
const LK_URL_KEY = 'dm.call.lkurl';
let lastLiveKitUrl: string | null = null;
AsyncStorage.getItem(LK_URL_KEY)
  .then(v => {
    lastLiveKitUrl = lastLiveKitUrl ?? v;
  })
  .catch(() => {});
function rememberLiveKit(url?: string) {
  if (!url || url === lastLiveKitUrl) return;
  lastLiveKitUrl = url;
  AsyncStorage.setItem(LK_URL_KEY, url).catch(() => {});
}
function prewarm() {
  if (!lastLiveKitUrl) return;
  try {
    void new Room().prepareConnection(lastLiveKitUrl).catch(() => {});
  } catch {
    /* only a head start */
  }
}
// Declining with a message, as WhatsApp offers.
const quickReplies = () =>
  (['call.reply.1', 'call.reply.2', 'call.reply.3', 'call.reply.4'] as const).map(k => t(k));

// Why each call ended on this phone (finish's note), for its quality summary (RoomWatcher), by call id.
const endNotes = new Map<string, string>();
function noteCallEnd(id: string | null | undefined, why: string) {
  if (!id) return;
  endNotes.set(id, why.slice(0, 80));
  if (endNotes.size > 20) endNotes.delete(endNotes.keys().next().value as string);
}
// LiveKit's DisconnectReason values (livekit/protocol).
const CLIENT_INITIATED = 1;
const DUPLICATE_IDENTITY = 2;
const PARTICIPANT_REMOVED = 4;
const ROOM_DELETED = 5;
// How long the other side may vanish (switching device, a lift, a tunnel: LiveKit keeps
// reconnecting for about this long) before a one-to-one call is treated as over without
// the server saying so. A group call waits longer for someone to come back.
const GONE_MS = 30_000;
const GROUP_GONE_MS = 120_000;

// The ringtone. On Android it has one owner, the native ringer (RingService, Ringer.kt):
// JavaScript only says when a call stops ringing here. Elsewhere (iPhone without
// CallKit) the app plays its own ringtone while open, following the silent switch.
let ringer: AudioPlayer | null = null;
function ring(on: boolean, callId?: string) {
  if (nativeCalls.nativeIncoming) {
    if (!on && callId) nativeCalls.stopRinging(callId);
    return;
  }
  try {
    if (!on) {
      ringer?.pause();
      ringer?.remove();
      ringer = null;
      return;
    }
    if (ringer) return;
    setAudioModeAsync({playsInSilentMode: false}).catch(() => {});
    ringer = createAudioPlayer(require('./sounds/ring.wav'), TONE_OPTIONS);
    ringer.loop = true;
    ringer.play();
  } catch {
    ringer = null; // vibration still rings
  }
}


// The id this phone rings a call under: its own, or, rung again in a group call, the id
// that ring went out under (Android rings each id once).
function ringIdOf(call: Call | null | undefined, me: string | undefined) {
  return call?.members.find(m => m.user === me)?.ringId || call?.id;
}
// Stop this phone ringing a call, under both ids.
function stopRings(call: Call | null | undefined, me: string | undefined) {
  if (!call) return;
  ring(false, call.id);
  const other = ringIdOf(call, me);
  if (other && other !== call.id) {
    nativeCalls.stopRinging(other);
    nativeCalls.ended(other);
  }
}

// "Calling…" until one of the other side's phones confirms it is ringing, then
// "Ringing…", like WhatsApp. A panel that doesn't report ringingAt yet: "Ringing…".
function outgoingStatus(call: Call | null) {
  const others = call?.members.filter(m => m.user !== call.startedBy) ?? [];
  if (!others.some(m => 'ringingAt' in m)) return t('call.ringing');
  return others.some(m => m.ringingAt) ? t('call.ringing') : t('call.calling');
}
// What an outgoing call that never connected shows.
const OUTCOME: Record<Outcome, StringKey> = {
  'No answer': 'call.no.answer',
  Declined: 'call.declined',
  Busy: 'call.busy',
};

// Which camera is in use. restartTrack re-opens the capture on the other camera, which
// works on every phone (the old private _switchCamera did nothing through LiveKit).
type Facing = 'user' | 'environment';
let facing: Facing = 'user';
const facingListeners = new Set<() => void>();
function setFacing(next: Facing) {
  facing = next;
  facingListeners.forEach(l => l());
}
function useFacing() {
  return useSyncExternalStore(
    l => {
      facingListeners.add(l);
      return () => void facingListeners.delete(l);
    },
    () => facing,
  );
}

// The calls live in my chats, from the panel (the truth, not this phone's last news).
const liveCalls = () =>
  relay<{calls: Call[]}>('calls.live').then(r => r.calls);

// What an ended call's screen says.
const endingText = (ending: Ending) =>
  typeof ending === 'string' ? t(OUTCOME[ending]) : ending.note;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
// Hang-ups and declines must reach the server, or the other side keeps ringing or sits in
// an empty call: retried through a network blip, given up only when the server refuses.
async function tell(operation: string, data: Record<string, unknown>) {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await relay(operation, data);
      return;
    } catch (error) {
      if (!transient(error)) return;
      await sleep(backoff(attempt));
    }
  }
}

const openSettings = () => Linking.openSettings().catch(() => {});
// No microphone, no call: the person is told how to allow it.
function micAlert() {
  Alert.alert(t('call.mic.title'), t('call.allow.mic'), [
    {text: t('cancel'), style: 'cancel'},
    {text: t('call.open.settings'), onPress: openSettings},
  ]);
}
// No camera: the call goes ahead as a voice call, and the person knows it.
function cameraAlert() {
  Alert.alert(t('call.camera'), t('call.camera.denied'), [
    {text: t('ok'), style: 'cancel'},
    {text: t('call.open.settings'), onPress: openSettings},
  ]);
}
// The microphone is required (refused: an error marked `mic`); the camera, for a video
// call, is not: the answer says whether it may be used.
async function permissions(video: boolean) {
  const mic = await requestRecordingPermissionsAsync();
  if (!mic.granted) {
    const error: any = new Error(t('call.allow.mic'));
    error.mic = true;
    throw error;
  }
  if (!video) return true;
  const camera = await ImagePicker.requestCameraPermissionsAsync().catch(() => null);
  return !!camera?.granted;
}

// One call at a time, shown over the whole app; minimize it to keep chatting.
// The minimized call's bar: below the status bar, notch or Dynamic Island, this tall.
const BAR = 36;
export function CallProvider({children}: {children: React.ReactNode}) {
  const messenger = useMaybeMessenger();
  const insets = useSafeAreaInsets();
  const me = messenger?.me;
  const meRef = useRef(me);
  meRef.current = me;
  const [s, setS] = useState<Session | null>(null);
  const ref = useRef<Session | null>(null);
  const ringTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Read through a function, so TypeScript doesn't narrow the ref across awaits.
  const now = useCallback(() => ref.current, []);
  const set = useCallback((next: Session | null) => {
    ref.current = next;
    setS(next);
  }, []);
  const patch = useCallback(
    (key: number, change: Partial<Session>) => {
      const current = ref.current;
      if (current?.key !== key) return;
      set({...current, ...change});
    },
    [set],
  );

  // Call waiting: the "X is calling" prompt over the call in progress (callWaiting.ts).
  const [waiting, setWaitingState] = useState<Waiting | null>(null);
  const waitingRef = useRef<Waiting | null>(null);
  const waitingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const setWaiting = useCallback((next: Waiting | null) => {
    const before = waitingRef.current;
    waitingRef.current = next;
    setWaitingState(next);
    if (waitingTimer.current) clearTimeout(waitingTimer.current);
    waitingTimer.current = null;
    if (!next) return;
    // "Call ended" shows for a moment; a ring nobody answers is gone after the ring time
    // even if its end never reaches this phone.
    const id = next.call.id;
    const phase = next.phase;
    waitingTimer.current = setTimeout(
      () => {
        const w = waitingRef.current;
        if (w?.call.id === id && w.phase === phase) setWaiting(null);
      },
      phase === 'ended' ? OUTCOME_MS : (RING_SECONDS + 10) * 1000,
    );
    if (before?.call.id !== id && phase === 'ringing')
      Vibration.vibrate([0, 300, 200, 300]);
  }, []);

  // Everything a call leaves behind on this phone: timers, ringing, its notifications and
  // the phone's own call record; the server is told when `operation` says so.
  const release = useCallback(
    (
      current: Session,
      operation?: 'calls.leave' | 'calls.decline',
      dropped = false,
    ) => {
      if (ringTimer.current) clearTimeout(ringTimer.current);
      Vibration.cancel();
      ring(false, current.call?.id);
      stopRings(current.call, meRef.current);
      if (current.call) {
        dismissCallNotifications(current.call.id);
        nativeCalls.ended(current.call.id);
        void nativeGuard.released(current.call.id);
      }
      if (current.wave?.id) {
        nativeCalls.ended(current.wave.id);
        void nativeGuard.released(current.wave.id);
        if (operation) void tell('calls.leave', {callId: current.wave.id});
        return;
      }
      if (operation && current.call)
        void tell(operation, {
          callId: current.call.id,
          // The server checks whether the employee carries on from another device.
          ...(dropped ? {dropped: true} : {}),
          devices: thisDevice.tokens(),
        });
    },
    [],
  );
  // My call is over while someone else still rings (call waiting): their call now rings
  // as an ordinary incoming call, once the panel confirms it still rings.
  const promoteWaiting = useCallback(() => {
    const w = waitingRef.current;
    if (!w || w.phase !== 'ringing') return;
    setWaiting(null);
    void stillRinging(w.call.id, meRef.current, liveCalls).then(check => {
      if (check.state === 'ringing' && !ref.current) onEvent.current(check.call);
    });
  }, [setWaiting]);
  // An ended call's screen: why it ended, with Call again and Close, for a moment (no
  // pop-up to dismiss), then it closes by itself. The call's media is let go at once.
  const showEnd = useCallback(
    (current: Session, outcome: Ending) => {
      set({...current, outcome, url: undefined, token: undefined, minimized: false});
      if (outcome === 'Busy') busyTone();
      setTimeout(() => {
        if (ref.current?.key === current.key && ref.current.outcome) {
          set(null);
          promoteWaiting();
        }
      }, current.answeredAt && !waitingRef.current ? RATE_MS : END_MS); // a waiting caller first
    },
    [set, promoteWaiting],
  );
  const finish = useCallback(
    (
      note?: string,
      operation?: 'calls.leave' | 'calls.decline',
      dropped = false,
    ) => {
      const current = ref.current;
      if (!current) return;
      // A call that was on (or being placed) ends with its beeps; a declined ring doesn't.
      if (!current.outcome && current.mode !== 'incoming' && (current.url || current.answeredAt))
        feel.ended();
      // Once per call: closing the end screen finishes again, but released nothing new.
      if (!current.outcome) {
        const why = [operation, note, dropped ? 'dropped' : ''].filter(Boolean).join(' · ');
        trail(sessionId(current), 'released', why);
        noteCallEnd(sessionId(current), dropped ? 'dropped' : why || 'ended');
      }
      release(current, operation, dropped);
      if (note && !current.outcome) return showEnd(current, {note});
      // An answered call shows "Call ended" for a moment (and asks how it was), as WhatsApp
      // does, instead of vanishing.
      if (current.answeredAt && !current.outcome)
        return showEnd(current, {note: t('call.ended')});
      set(null);
      promoteWaiting();
    },
    [set, release, promoteWaiting, showEnd],
  );
  // An outgoing call that never connected: "No answer", "Declined" or "Busy".
  const conclude = useCallback(
    (outcome: Outcome, operation?: 'calls.leave') => {
      const current = ref.current;
      if (!current || current.outcome) return;
      if (outcome !== 'Busy') feel.ended(); // Busy has its own tone
      trail(sessionId(current), 'outcome', outcome);
      release(current, operation);
      showEnd(current, outcome);
    },
    [release, showEnd],
  );

  const start = useCallback(
    async (conversationId: string, video: boolean) => {
      // A call that just ended ("No answer" still showing) is no call.
      if (ref.current?.outcome) set(null);
      if (ref.current) return Alert.alert(t('call.fallback'), t('call.already'));
      busyTone(false);
      const key = ++keys;
      set({key, call: null, conversationId, mode: 'outgoing', video});
      prewarm();
      try {
        if (!(await permissions(video)) && video) {
          video = false;
          patch(key, {video: false});
          cameraAlert();
        }
        const result = await relay('calls.start', {conversationId, video});
        if (now()?.key !== key)
          return result.busy
            ? undefined
            : tell('calls.leave', {callId: result.call.id});
        // They are on another call: the panel recorded it as missed for them, and nothing
        // rings. "Busy" and the busy tone, then the screen closes.
        if (result.busy) {
          earlyEvents.current.clear();
          patch(key, {call: result.call});
          return conclude('Busy');
        }
        rememberLiveKit(result.url);
        trail(result.call.id, 'placed', video ? 'video' : 'voice');
        // Joining a group call already under way connects straight away.
        patch(key, {
          call: result.call,
          url: result.url,
          token: result.token,
          mode: result.call.answeredAt ? 'connecting' : 'outgoing',
        });
        // Something happened to the call before its id came back (a quick decline).
        const early = earlyEvents.current.get(result.call.id);
        earlyEvents.current.clear();
        if (early) onEvent.current(early);
        if (!result.call.answeredAt)
          ringTimer.current = setTimeout(
            () =>
              now()?.key === key &&
              now()?.mode === 'outgoing' &&
              conclude('No answer', 'calls.leave'),
            RING_SECONDS * 1000,
          );
      } catch (error: any) {
        if (error?.mic) {
          if (now()?.key === key) finish();
          return micAlert();
        }
        if (now()?.key === key)
          finish(error.message || t('call.start.failed'));
      }
    },
    [set, patch, finish, conclude, now],
  );

  const startWave = useCallback(
    async (conversationId: string, user: string, extension: string) => {
      if (ref.current?.outcome) set(null);
      if (ref.current) return Alert.alert(t('call.fallback'), t('call.already'));
      busyTone(false);
      const key = ++keys;
      set({key, call: null, conversationId, mode: 'outgoing', video: false, wave: {user, extension}});
      try {
        await permissions(false);
        const result = await relay('calls.start', {video: false, wave: user});
        if (now()?.key !== key) return tell('calls.leave', {callId: result.wave.id});
        patch(key, {
          url: result.url,
          token: result.token,
          wave: {user, extension: result.wave.extension ?? extension, id: result.wave.id},
        });
        ringTimer.current = setTimeout(
          () =>
            now()?.key === key &&
            now()?.mode === 'outgoing' &&
            conclude('No answer', 'calls.leave'),
          (RING_SECONDS + 5) * 1000,
        );
      } catch (error: any) {
        if (error?.mic) {
          if (now()?.key === key) finish();
          return micAlert();
        }
        if (now()?.key === key) finish(error.message || t('call.start.failed'));
      }
    },
    [set, patch, finish, conclude, now],
  );

  const join = useCallback(
    async (given: Call, video: boolean, answer = false, title?: string) => {
      if (ref.current?.outcome) set(null);
      // The call already on screen: the same id, or (Answer on a ring that went out under
      // its Ring again id) the call ringing in that chat.
      const current =
        ref.current?.call?.id === given.id ||
        (ref.current?.mode === 'incoming' &&
          ref.current.call &&
          ref.current.conversationId === given.conversationId)
          ? ref.current
          : null;
      if (ref.current && !current)
        return Alert.alert(t('call.fallback'), t('call.already'));
      // Already showing this call (it arrived on the live stream): keep what we know of it
      // rather than the call alert's sketch.
      const call = current?.call ?? given;
      if (ringTimer.current) clearTimeout(ringTimer.current);
      Vibration.cancel();
      ring(false, call.id);
      stopRings(call, me);
      if (given.id !== call.id) {
        nativeCalls.stopRinging(given.id);
        nativeCalls.ended(given.id);
      }
      dismissCallNotifications(call.id);
      const key = current?.key ?? ++keys;
      set({
        key,
        call,
        conversationId: call.conversationId,
        mode: 'connecting',
        video,
        incoming: call.startedBy !== me,
        title: title ?? current?.title,
      });
      // iPhone: answered in the app's own screen. CallKit stops ringing now, not once the
      // server has answered (seconds on a slow network).
      if (answer)
        new Set([call.id, given.id, ringIdOf(call, me)]).forEach(
          id => id && callKit.answered(id),
        );
      const request = () =>
        relay('calls.join', {
          callId: call.id,
          ...(answer ? {answer: true} : {}),
          devices: thisDevice.tokens(),
        });
      trail(call.id, 'join', answer ? 'answer' : 'join');
      // The microphone check and the server's answer run together: Answer connects sooner.
      const allowed = permissions(video).then(
        ok => ({ok, error: null as any}),
        (error: any) => ({ok: false, error}),
      );
      try {
        let result;
        for (let attempt = 0; ; attempt++) {
          try {
            result = await request();
            break;
          } catch (error: any) {
            // Answered from the lock screen, the app only just started: the network may
            // take a few seconds to come up (mobile data, a VPN). The server's own refusals
            // (ended, answered elsewhere) aren't retried.
            if (!answer || error?.status) throw error;
            if (attempt >= 4) throw new Error(t('call.answer.unreachable'));
            await sleep(1000 * (attempt + 1));
            if (now()?.key !== key) return;
          }
        }
        const perm = await allowed;
        if (perm.error) throw perm.error;
        if (!perm.ok && video) {
          video = false;
          patch(key, {video: false});
          cameraAlert();
        }
        if (now()?.key !== key)
          return tell('calls.leave', {callId: call.id});
        reportEvent(`call_joined ${call.id}`);
        trail(call.id, 'joined');
        rememberLiveKit(result.url);
        // Answered under a Ring again id: the panel answers with the real call.
        if (result.call.id !== call.id) {
          nativeCalls.stopRinging(call.id);
          nativeCalls.ended(call.id);
        }
        patch(key, {call: result.call, url: result.url, token: result.token});
      } catch (error: any) {
        reportEvent(`call_join_refused ${call.id}: ${error?.message ?? 'error'}`);
        trail(call.id, 'join_refused', error?.message ?? 'error');
        if (error?.mic) {
          if (now()?.key === key) finish(undefined, 'calls.decline');
          return micAlert();
        }
        if (now()?.key === key)
          finish(error.message || t('call.join.failed'));
      }
    },
    [set, patch, finish, now, me],
  );

  // Signing out of Messenger ends a call in progress.
  useEffect(
    () => () => {
      if (!ref.current) return;
      trail(sessionId(ref.current), 'hangup', 'messenger closed');
      finish(undefined, 'calls.leave');
    },
    [messenger, finish],
  );

  // Calls arrive on the live stream (or from the push that opened the app).
  const earlyEvents = useRef(new Map<string, Call>());
  const blockedDeclined = useRef(new Set<string>());
  const onEvent = useRef<(call: Call) => void>(() => {});
  useEffect(() => {
    if (!messenger) return;
    const handle = (call: Call) => {
      // A call that just ended ("No answer" still showing) is no call.
      const current = ref.current?.outcome ? null : ref.current;
      const mine = call.members.find(m => m.user === me)?.state;
      // A call from someone I blocked: it never rings here (once per call). It isn't
      // declined either, so the caller sees "No answer", not that they are blocked.
      if (
        !call.endedAt &&
        call.startedBy !== me &&
        mine === 'ringing' &&
        messenger.isBlocked(call.startedBy)
      ) {
        if (current?.call?.id === call.id) finish();
        else if (!blockedDeclined.current.has(call.id)) {
          blockedDeclined.current.add(call.id);
          callKit.endCall(call.id);
          nativeCalls.stopRinging(ringIdOf(call, me)!);
        }
        return;
      }
      // Our own call starting, before calls.start answered with its id.
      if (
        current &&
        !current.call &&
        call.conversationId === current.conversationId
      ) {
        earlyEvents.current.set(call.id, call);
        return;
      }
      if (current?.call?.id === call.id) {
        // Not answered: "Declined" or "No answer" on the call screen for a moment.
        const outcome = current.mode === 'outgoing' ? outgoingEnd(call) : null;
        if (outcome) return conclude(outcome);
        if (call.endedAt) return finish();
        // Answered or declined on the ERP desk: stop ringing here.
        if (current.mode === 'incoming' && mine !== 'ringing') return finish();
        const answered = call.members.some(
          m => m.user !== me && m.state === 'joined',
        );
        if (current.mode === 'outgoing' && answered) {
          if (ringTimer.current) clearTimeout(ringTimer.current);
          return patch(current.key, {
            call,
            mode: 'active',
            answeredAt: Date.now(),
          });
        }
        return patch(current.key, {call});
      }
      // Call waiting: someone calls while I'm on another call. Offered once, as a prompt
      // over the call that follows that call's state: it goes away by itself when the
      // caller hangs up, it is answered elsewhere or it stops ringing (callWaiting.ts).
      const w = waitingRef.current;
      if (current || w?.call.id === call.id) {
        const next = waitingAfter(
          w,
          call,
          me,
          current?.call?.id,
          !!current,
          waitingAsked.current,
        );
        if (next && next.call.id !== w?.call.id) waitingAsked.current.add(call.id);
        if (next !== w) setWaiting(next);
        if (current || w?.call.id === call.id) return;
      }
      if (
        current ||
        call.endedAt ||
        call.startedBy === me ||
        mine !== 'ringing'
      )
        return;
      const key = ++keys;
      set({
        key,
        call,
        conversationId: call.conversationId,
        mode: 'incoming',
        video: call.video,
      });
      if (nativeCalls.nativeIncoming) {
        // Android: ring and show it natively, exactly as the push does (the push may be
        // late, or already have rung it: one ring per call either way). The panel already
        // counts a phone with the live stream open as ringing.
        const conv = messenger.convs.get(call.conversationId);
        nativeCalls.presentIncoming(
          ringIdOf(call, me)!,
          call.conversationId,
          // A group call names who is calling too ("Sales Team · Omar Khan").
          conv?.kind === 'group'
            ? groupCaller(
                convTitle(conv, messenger.people),
                personOf(messenger.people, call.startedBy).name,
              )
            : conv
            ? convTitle(conv, messenger.people)
            : personOf(messenger.people, call.startedBy).name,
          call.video,
        );
      } else if (
        !callKit.has(call.id) &&
        !callKit.has(ringIdOf(call, me) ?? call.id)
      ) {
        // iPhone: when CallKit already rings it, the app doesn't ring on top of it.
        Vibration.vibrate([0, 600, 400, 600, 400], true);
        ring(true);
      }
      reportEvent(`incoming call on the live stream ${call.id}`);
      trail(call.id, 'ringing', 'live stream');
      prewarm();
      // iPhone: CallKit's own ring is already on screen (the VoIP push usually beats the
      // live stream), so the app's ringtone steps aside rather than ringing twice.
      if (callKit.available)
        setTimeout(() => {
          if (now()?.key === key && callKit.has(call.id)) {
            ring(false);
            Vibration.cancel();
          }
        }, 1500);
      // The caller gives up after RING_SECONDS; stop ringing a little after that.
      ringTimer.current = setTimeout(
        () => now()?.key === key && now()?.mode === 'incoming' && finish(),
        (RING_SECONDS + 10) * 1000,
      );
    };
    onEvent.current = handle;
    return messenger.onCalls(handle);
  }, [messenger, me, set, patch, finish, conclude, now, setWaiting]);
  const waitingAsked = useRef(new Set<string>());

  // The call-waiting prompt's buttons.
  const declineWaiting = useCallback(() => {
    const w = waitingRef.current;
    if (!w) return;
    setWaiting(null);
    if (w.phase === 'ended') return;
    void tell('calls.decline', {
      callId: w.call.id,
      devices: thisDevice.tokens(),
    });
  }, [setWaiting]);
  // End call & answer: only once the panel confirms the call still rings for me. If it
  // stopped (the caller hung up a moment ago), "Call ended" and my call carries on.
  const answerWaiting = useCallback(async () => {
    const w = waitingRef.current;
    if (!w || w.phase !== 'ringing') return;
    setWaiting({...w, phase: 'checking', note: undefined});
    const check = await stillRinging(w.call.id, meRef.current, liveCalls);
    const after = waitingRef.current;
    // Its end reached the phone meanwhile: the prompt already says "Call ended".
    if (after?.call.id !== w.call.id || after.phase !== 'checking') return;
    if (check.state === 'over') return setWaiting({call: w.call, phase: 'ended'});
    if (check.state === 'unreachable')
      return setWaiting({
        ...after,
        phase: 'ringing',
        note: t('call.waiting.unreachable'),
      });
    setWaiting(null);
    finish(undefined, 'calls.leave');
    setTimeout(() => join(check.call, check.call.video, true), 300);
  }, [setWaiting, finish, join]);

  // Android: once connecting, the call keeps its microphone and camera with the screen
  // locked (an ongoing-call service) and is registered with Telecom for headset, car and
  // watch buttons. Registered once per call.
  const registered = useRef<string | null>(null);
  const callId = s?.url ? sessionId(s) : null;
  useEffect(() => {
    const current = ref.current;
    if (!callId || !current || registered.current === callId) return;
    registered.current = callId;
    const conv = messenger?.convs.get(current.conversationId);
    const name = current.wave && messenger
      ? personOf(messenger.people, current.wave.user).name
      : conv
      ? convTitle(conv, messenger!.people)
      : current.call && messenger
      ? personOf(messenger.people, current.call.startedBy).name
      : t('call.fallback');
    const {conversationId, video, incoming} = current;
    rememberLiveKit(current.url);
    // A call the phone still holds from before is let go first (in this order: ending it
    // stops the ongoing-call service, which this call then starts again).
    void nativeGuard.reconcile(callId).then(() => {
      if (sessionId(ref.current) !== callId || !ref.current?.url) return; // over already
      nativeCalls.started(callId, conversationId, name, video, !!incoming);
      return nativeGuard.started(callId);
    });
  }, [callId, messenger]);
  // The app's JavaScript just started: a call held from before it is over.
  useEffect(() => {
    void nativeGuard.reconcile(sessionId(ref.current));
  }, []);
  // Each sound's fate goes into the trail of the call on screen (callFeedback.ts). Kept after
  // the call ends: its "ended" beeps report a moment later.
  const onScreen = s ? sessionId(s) : null;
  useEffect(() => {
    if (onScreen)
      setToneReporter((kind, how, result) => trail(onScreen, 'tone', `${kind} ${how} ${result}`));
  }, [onScreen]);
  const active = s?.mode === 'active' ? sessionId(s) : null;
  useEffect(() => {
    if (!active) return;
    nativeCalls.connected(active);
    // The other side picked up (or the call is through): a chime and a double tap.
    feel.connected();
    trail(active, 'active');
  }, [active]);
  // Hung up from the ongoing-call notification, a headset, a car or a watch.
  useEffect(
    () =>
      onNativeHangUp(id => {
        const current = ref.current;
        // No call on screen: the notification outlived its call (the screen lost it).
        // Let the phone's machinery go, or its "Ongoing voice call" never leaves. A tap for
        // another call while one is on screen is left alone: ending it would stop the
        // ongoing-call service of the call in progress.
        if (!current) {
          trail(id, 'stale_hangup', 'no call on screen');
          return void nativeGuard.hangUpWithoutCall(id || null);
        }
        if (id && sessionId(current) && sessionId(current) !== id) return;
        trail(sessionId(current), 'hangup', 'notification, headset or system');
        finish(
          undefined,
          current.mode === 'incoming' ? 'calls.decline' : 'calls.leave',
        );
      }),
    [finish],
  );
  // A voice call on the earpiece darkens the screen at the ear; a video call shrinks
  // into a floating window when the person leaves the app.
  const voiceCall = !!s?.url && !s.video && !s.minimized;
  const videoCall = !!s?.url && !!s?.video && !s.minimized;
  useEffect(() => {
    if (!voiceCall) return;
    nativeCalls.setProximity(true);
    return () => nativeCalls.setProximity(false);
  }, [voiceCall]);
  // A voice note pauses for a call, and none starts during one (voice.ts).
  const busy = !!s;
  useEffect(() => {
    setVoiceInCall(busy);
    setCallActive(busy);
  }, [busy]);
  useEffect(() => {
    if (!videoCall) return;
    nativeCalls.setPip(true);
    return () => nativeCalls.setPip(false);
  }, [videoCall]);
  useEffect(() => {
    if (!s?.url) return;
    activateKeepAwakeAsync('call').catch(() => {});
    return () => {
      deactivateKeepAwake('call');
    };
  }, [s?.url]);
  const present = useCallback((call: Call) => onEvent.current(call), []);
  const api = useMemo(
    () => ({start, startWave, join, present, current: s?.outcome ? null : s}),
    [start, startWave, join, present, s],
  );
  // Always the same Provider, signed in or not, so signing in or out of Messenger never
  // remounts the app below it.
  if (!messenger)
    return <Context.Provider value={api}>{children}</Context.Provider>;
  const c = s ? messenger.convs.get(s.conversationId) : null;
  const title = s?.wave
    ? personOf(messenger.people, s.wave.user).name
    : c
    ? convTitle(c, messenger.people)
    : s?.title
    ? s.title
    : s?.call?.startedBy
    ? personOf(messenger.people, s.call.startedBy).name
    : t('call.fallback');
  // A minimized call's bar takes its own space at the top, as on WhatsApp: the app moves down
  // under it, so the bar never covers a screen's header (its Back button) and screens' own
  // safe areas see they are already clear of the notch.
  const barTop = Math.max(insets.top, 20);
  return (
    <Context.Provider value={api}>
      <View style={{flex: 1, paddingTop: s?.minimized ? barTop + BAR : 0}}>
        {children}
      </View>
      {s ? (
        <CallView
          barTop={barTop}
          s={s}
          title={title}
          group={c?.kind === 'group'}
          caller={
            s.call?.startedBy
              ? personOf(messenger.people, s.call.startedBy).name
              : undefined
          }
          peer={
            s.wave
              ? personOf(messenger.people, s.wave.user)
              : c?.peer
              ? personOf(messenger.people, c.peer)
              : s.call?.startedBy
              ? personOf(messenger.people, s.call.startedBy)
              : undefined
          }
          onAccept={() => {
            feel.press();
            if (s.call) void join(s.call, s.video, true);
          }}
          onDecline={() => {
            feel.press();
            trail(sessionId(s), 'declined', 'button');
            finish(undefined, 'calls.decline');
          }}
          onDeclineWithMessage={text => {
            const conversationId = s.conversationId;
            trail(sessionId(s), 'declined', 'with a message');
            finish(undefined, 'calls.decline');
            messenger.send(conversationId, text).catch(() => {});
          }}
          onHangUp={() => {
            feel.press();
            trail(sessionId(s), 'hangup', 'button');
            finish(undefined, 'calls.leave');
          }}
          onConnected={() => {
            trail(sessionId(s), 'livekit_connected');
            patch(
              s.key,
              s.mode === 'connecting'
                ? {
                    mode: 'active',
                    // Joining a call under way (or moving it here) keeps its real length.
                    answeredAt: s.call?.answeredAt
                      ? Math.min(Date.now(), Date.parse(s.call.answeredAt))
                      : Date.now(),
                  }
                : {},
            );
          }}
          onAnswered={() => {
            if (s.mode !== 'outgoing') return;
            if (ringTimer.current) clearTimeout(ringTimer.current);
            patch(s.key, {mode: 'active', answeredAt: Date.now()});
          }}
          onMinimize={minimized => patch(s.key, {minimized})}
          onClose={() => finish()}
          onCallAgain={() =>
            s.wave
              ? startWave(s.conversationId, s.wave.user, s.wave.extension)
              : start(s.conversationId, s.video)
          }
          onError={text => {
            trail(sessionId(s), 'livekit_error', text);
            finish(text, 'calls.leave');
          }}
          onEnded={(note, tellServer, dropped) => {
            trail(sessionId(s), 'room_ended', note ?? 'by the server');
            finish(note, tellServer ? 'calls.leave' : undefined, dropped);
          }}
        />
      ) : null}
      {waiting ? (
        <WaitingPrompt
          top={barTop + (s?.minimized ? BAR : 0) + 8}
          waiting={waiting}
          name={waitingName(messenger, waiting.call)}
          onDecline={declineWaiting}
          onAnswer={() => void answerWaiting()}
        />
      ) : null}
    </Context.Provider>
  );
}

type ViewProps = {
  s: Session;
  // Where the minimized bar's text starts: below the status bar, notch or Dynamic Island.
  barTop?: number;
  title: string;
  group: boolean;
  peer?: ReturnType<typeof personOf>;
  // Who started the call (a group call's ring says who is calling).
  caller?: string;
  onAccept: () => void;
  onDecline: () => void;
  onDeclineWithMessage?: (text: string) => void;
  onHangUp: () => void;
  onConnected: () => void;
  onAnswered: () => void;
  onMinimize: (v: boolean) => void;
  // An ended call's screen: close it now, or call the chat again.
  onClose: () => void;
  onCallAgain: () => void;
  onError: (text: string) => void;
  onEnded: (
    note: string | undefined,
    tellServer: boolean,
    dropped?: boolean,
  ) => void;
};
function CallView(p: ViewProps) {
  const {s} = p;
  // The audio session is configured and started before the room connects (LiveKit's
  // order), so the first words are never lost to an unready audio route.
  const [audioReady, setAudioReady] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  // The video quality is chosen once per call, from the network it starts on.
  const options = useMemo(() => {
    CAMERA = onCellular ? CAMERA_SD : CAMERA_HD;
    return roomOptions(onCellular);
  }, [s.key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!s.url) return;
    let stopped = false;
    setAudioReady(false);
    const began = Date.now();
    (async () => {
      try {
        // Android: the ring-back tone mixes with the call instead of taking audio focus
        // (ringback.ts). Before the call's audio session, which then sets the call's route.
        await beforeCallAudio();
        // Voice calls start on the earpiece and video calls on the speaker, as on a phone.
        await AudioSession.configureAudio({
          android: {
            preferredOutputList: s.video
              ? ['speaker', 'headset', 'bluetooth']
              : ['earpiece', 'headset', 'bluetooth'],
            audioTypeOptions: {} as any,
          },
          ios: {defaultOutput: s.video ? 'speaker' : 'earpiece'},
        });
        if (!stopped) await AudioSession.startAudioSession();
      } catch (error: any) {
        // Connect anyway: the system's default route still carries the call.
        reportEvent(`livekit audio session failed: ${error?.message ?? error}`);
      }
      if (!stopped) {
        reportEvent(`livekit_connection_started ${s.call?.id ?? ''}`);
        // How long the phone's audio took before LiveKit could connect (Answer to voice).
        trail(sessionId(s), 'audio_ready', `${Date.now() - began} ms`);
        setAudioReady(true);
      }
    })();
    return () => {
      stopped = true;
      AudioSession.stopAudioSession().catch(() => {});
    };
  }, [s.url, s.video, s.call?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // The caller hears the ring-back tone until someone answers (or the call ends), started
  // once the call's audio is ready so the call's audio session doesn't silence it.
  const ringing =
    shouldRingBack(s.mode, audioReady, nativeCalls.nativeFeedback) && !s.outcome;
  // Whether it really sounded goes into the call's trail.
  useEffect(() => {
    const id = sessionId(s);
    if (nativeCalls.nativeFeedback) {
      if (ringing)
        void nativeCalls.ringback(true).then(r => {
          if (r) trail(id, 'tone', `ringback native ${r}`);
        });
      else void nativeCalls.ringback(false);
      return () => void nativeCalls.ringback(false);
    }
    ringBack(ringing);
    if (!ringing) return () => ringBack(false);
    const check = setTimeout(
      () => trail(id, 'tone', `ringback wav ${ringBackPlaying() ? 'ok' : 'not playing'}`),
      2000,
    );
    return () => {
      clearTimeout(check);
      ringBack(false);
    };
  }, [ringing]); // eslint-disable-line react-hooks/exhaustive-deps
  // The connection dropped and is coming back (Wi-Fi to mobile data, a lift): heard and
  // felt, not only written on the screen; and again when it is back.
  const wasLost = useRef(false);
  useEffect(() => {
    if (reconnecting) {
      wasLost.current = true;
      feel.lost();
      trail(sessionId(s), 'reconnecting');
    } else if (wasLost.current) {
      wasLost.current = false;
      feel.back();
      trail(sessionId(s), 'reconnected');
    }
  }, [reconnecting]); // eslint-disable-line react-hooks/exhaustive-deps
  const status = s.outcome
    ? endingText(s.outcome)
    : s.mode === 'incoming'
      ? p.group && p.caller
        ? t(s.video ? 'call.is.calling.video' : 'call.is.calling.voice', {name: p.caller})
        : s.video
        ? t('calls.incoming.video')
        : t('calls.incoming.voice')
      : reconnecting
      ? t('call.reconnecting')
      : s.mode === 'outgoing'
      ? s.wave
        ? t('call.wave.ringing', {ext: s.wave.extension})
        : outgoingStatus(s.call)
      : s.mode === 'connecting'
      ? t('call.connecting')
      : '';
  const inner = <Stage {...p} status={status} />;
  if (!s.url) return <Shell {...p}>{inner}</Shell>;
  return (
    <Shell {...p}>
      <LiveKitRoom
        serverUrl={s.url}
        token={s.token}
        connect={audioReady}
        audio
        video={s.video ? {facingMode: 'user', ...CAMERA} : false}
        options={options}
        onConnected={() => {
          reportEvent(`livekit_connected ${s.call?.id ?? ''}`);
          p.onConnected();
        }}
        onError={error => {
          reportEvent(`livekit connection failed: ${error?.message ?? error}`);
          p.onError(t('call.connection.failed'));
        }}>
        <RoomWatcher {...p} onReconnecting={setReconnecting} />
        <WeakConnection />
        <SystemControls callId={sessionId(s) ?? undefined} />
        {inner}
      </LiveKitRoom>
    </Shell>
  );
}
// Why the connection ended decides what to tell the person and the server.
// This phone's own connection is poor or lost: said on screen, as phone apps do, after 3 s so
// a passing dip doesn't flash. Gone as soon as it is good again.
function WeakConnection() {
  const room = useRoomContext();
  const [weak, setWeak] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const changed = (q: unknown, participant: any) => {
      if (!participant?.isLocal) return;
      if (timer) clearTimeout(timer);
      timer = null;
      if (q === 'poor' || q === 'lost') timer = setTimeout(() => setWeak(true), 3000);
      else setWeak(false);
    };
    room.on('connectionQualityChanged', changed);
    return () => {
      if (timer) clearTimeout(timer);
      room.off('connectionQualityChanged', changed);
    };
  }, [room]);
  if (!weak) return null;
  return (
    <View style={styles.weakPill} pointerEvents="none" accessibilityLiveRegion="polite">
      <Ionicons name="cellular-outline" size={14} color="#fff" />
      <Text style={styles.mutedText}>{t('call.weak')}</Text>
    </View>
  );
}

function RoomWatcher({
  s,
  group,
  onEnded,
  onAnswered,
  onReconnecting,
}: ViewProps & {onReconnecting: (on: boolean) => void}) {
  const room = useRoomContext();
  const remote = useRemoteParticipants();
  const latest = useRef({s, onEnded, onAnswered});
  latest.current = {s, onEnded, onAnswered};
  // This phone's own connection is coming back: the others "gone" meanwhile isn't news.
  const [ownLost, setOwnLost] = useState(false);
  // A network change (Wi-Fi to mobile data, a tunnel): LiveKit reconnects by itself; the
  // screen says so instead of looking frozen.
  useEffect(() => {
    const lost = () => {
      reportEvent(`livekit_reconnecting ${latest.current.s.call?.id ?? ''}`);
      onReconnecting(true);
      setOwnLost(true);
    };
    const back = () => {
      reportEvent(`livekit_reconnected ${latest.current.s.call?.id ?? ''}`);
      onReconnecting(false);
      setOwnLost(false);
    };
    room.on('reconnecting', lost);
    room.on('reconnected', back);
    return () => {
      room.off('reconnecting', lost);
      room.off('reconnected', back);
    };
  }, [room, onReconnecting]);
  useEffect(() => {
    const onDisconnected = (reason?: number) => {
      trail(sessionId(latest.current.s), 'livekit_disconnected', `reason ${reason ?? 'none'}`);
      const end = latest.current.onEnded;
      if (reason === CLIENT_INITIATED) return; // we hung up
      // The same employee picked the call up on another device: it carries on there.
      if (reason === DUPLICATE_IDENTITY)
        return end(t('call.other.device'), false);
      if (reason === ROOM_DELETED || reason === PARTICIPANT_REMOVED) {
        // A Wave call the phone never answered: its room closes when the phone stops ringing.
        const {s: now} = latest.current;
        if (now.wave && now.mode === 'outgoing') return end(t('call.no.answer'), false);
        return end(undefined, false); // the server ended the call
      }
      end(t('call.dropped'), true, true);
    };
    room.on('disconnected', onDisconnected);
    return () => {
      room.off('disconnected', onDisconnected);
    };
  }, [room]);
  // How the connection held up, sent when the call's room closes (callTrail.ts): changes of
  // this phone's connection quality, how often it was poor or lost, reconnections.
  // The call's WebRTC statistics too (callStats.ts): jitter, loss, round trip, bitrate, relay or direct, sent
  // to the panel's diagnostics when the call ends (diagnostics.ts), for calls where the others were heard.
  useEffect(() => {
    const id = sessionId(latest.current.s);
    const seen = {poor: 0, lost: 0, changes: 0, reconnects: 0, since: Date.now()};
    let connectedAt: number | null = (room as any).state === 'connected' ? Date.now() : null;
    let iceRestarts = 0;
    let disconnect: string | null = null;
    const sampler = createStatsSampler(room as any);
    const quality = (q: unknown, participant: any) => {
      if (!participant?.isLocal) return;
      seen.changes++;
      if (q === 'poor') seen.poor++;
      if (q === 'lost') seen.lost++;
    };
    const again = () => {
      seen.reconnects++;
    };
    const connected = () => {
      connectedAt ??= Date.now();
    };
    // LiveKit resumes a dropped connection with an ICE restart (its engine's "resuming").
    const resuming = () => {
      iceRestarts++;
    };
    const gone = (reason?: number) => {
      disconnect =
        reason === CLIENT_INITIATED
          ? null // this phone hung up: finish says why
          : reason === DUPLICATE_IDENTITY
            ? 'answered on another device'
            : reason === ROOM_DELETED || reason === PARTICIPANT_REMOVED
              ? 'ended by the server'
              : `disconnected (${reason ?? 'no reason'})`;
    };
    const engine = (room as any).engine;
    room.on('connectionQualityChanged', quality);
    room.on('reconnecting', again);
    room.on('connected', connected);
    room.on('disconnected', gone);
    try {
      engine?.on?.('resuming', resuming);
    } catch {
      /* an internal event: only a count */
    }
    return () => {
      room.off('connectionQualityChanged', quality);
      room.off('reconnecting', again);
      room.off('connected', connected);
      room.off('disconnected', gone);
      try {
        engine?.off?.('resuming', resuming);
      } catch {}
      const {since, ...counts} = seen;
      trail(
        id,
        'quality',
        JSON.stringify({seconds: Math.round((Date.now() - since) / 1000), ...counts}),
      );
      try {
        const samples = sampler.stop();
        // Connected time counts from the answer: a caller's room is open while the call still rings.
        if (id && connectedAt && sampler.heard())
          diagnostics.addCall(
            summarize(id, samples, {
              startedAt: callStart(connectedAt, latest.current.s.answeredAt),
              endedAt: Date.now(),
              endReason: disconnect ?? endNotes.get(id) ?? 'ended',
              reconnects: seen.reconnects,
              iceRestarts,
              network: networkType,
            }),
          );
      } catch {
        /* the summary is optional */
      }
    };
  }, [room]);
  // Someone answered: start the call timer here even before the server's event.
  // A Wave call's phone joins as soon as it is dialled: it has answered when its SIP status
  // turns "active".
  const waveCall = !!s.wave;
  useEffect(() => {
    if (!remote.length || latest.current.s.mode !== 'outgoing') return;
    if (!waveCall || remote.some(phoneAnswered)) latest.current.onAnswered();
  }, [remote, waveCall]);
  useEffect(() => {
    if (!waveCall) return;
    const changed = () => {
      if (
        latest.current.s.mode === 'outgoing' &&
        [...room.remoteParticipants.values()].some(phoneAnswered)
      )
        latest.current.onAnswered();
    };
    room.on('participantAttributesChanged', changed);
    return () => {
      room.off('participantAttributesChanged', changed);
    };
  }, [room, waveCall]);
  // Everyone else gone for a while (their app was killed, or this phone missed the
  // server's "ended" while in the background): end it rather than sit in an empty room.
  const answered = !!s.answeredAt;
  useEffect(() => {
    if (!answered || remote.length || ownLost) return;
    const timer = setTimeout(
      () =>
        latest.current.onEnded(
          group ? t('call.everyone.left') : t('call.ended'),
          true,
        ),
      group ? GROUP_GONE_MS : GONE_MS,
    );
    return () => clearTimeout(timer);
  }, [answered, remote.length, group, ownLost]);
  return null;
}

// The call's microphone and camera against the phone itself, whatever the call screen
// shows (full, minimized or floating):
// - iPhone: Mute on CallKit's screen, the lock screen, AirPods or a car mutes the call, and
//   the app's own Mute shows there too. Android: a headset's, car's or watch's Mute (Telecom)
//   mutes the call, and unmuting in the app lifts it (builds from versionCode 4).
// - Hold ("Hold & Accept" on a phone call or another app's call): the microphone and camera
//   stop while held and come back as they were.
// - iPhone video: the camera can't run with the app in the background, so it is turned off
//   (the others see the photo, not a frozen picture) and back on on return.
function SystemControls({callId}: {callId?: string}) {
  const {localParticipant, isMicrophoneEnabled, isCameraEnabled} =
    useLocalParticipant();
  const latest = useRef({localParticipant, isMicrophoneEnabled, isCameraEnabled});
  latest.current = {localParticipant, isMicrophoneEnabled, isCameraEnabled};
  const micSeen = useRef(false);
  useEffect(() => {
    if (isMicrophoneEnabled) micSeen.current = true;
    if (callId && micSeen.current) nativeCalls.setMuted(callId, !isMicrophoneEnabled);
  }, [callId, isMicrophoneEnabled]);
  useEffect(() => {
    const matches = (id: string) => !callId || !id || id === callId;
    const stopMute = nativeCalls.onMute((id, muted) => {
      if (!matches(id)) return;
      latest.current.localParticipant.setMicrophoneEnabled(!muted).catch(() => {});
    });
    let beforeHold: {mic: boolean; camera: boolean} | null = null;
    const stopHold = nativeCalls.onHold((id, held) => {
      if (!matches(id)) return;
      const lp = latest.current.localParticipant;
      if (held && !beforeHold) {
        beforeHold = {
          mic: latest.current.isMicrophoneEnabled,
          camera: latest.current.isCameraEnabled,
        };
        lp.setMicrophoneEnabled(false).catch(() => {});
        lp.setCameraEnabled(false).catch(() => {});
      } else if (!held && beforeHold) {
        const was = beforeHold;
        beforeHold = null;
        if (was.mic) lp.setMicrophoneEnabled(true).catch(() => {});
        if (was.camera) lp.setCameraEnabled(true).catch(() => {});
      }
    });
    return () => {
      stopMute();
      stopHold();
    };
  }, [callId]);
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    let cameraWasOn = false;
    const sub = AppState.addEventListener('change', next => {
      const lp = latest.current.localParticipant;
      if (next === 'background' && latest.current.isCameraEnabled) {
        cameraWasOn = true;
        lp.setCameraEnabled(false).catch(() => {});
      } else if (next === 'active' && cameraWasOn) {
        cameraWasOn = false;
        lp.setCameraEnabled(true).catch(() => {});
      }
    });
    return () => sub.remove();
  }, []);
  return null;
}

// Who the waiting call is from: the person, or for a group call the group and the caller.
function waitingName(
  messenger: NonNullable<ReturnType<typeof useMaybeMessenger>>,
  call: Call,
) {
  const caller = personOf(messenger.people, call.startedBy).name;
  const conv = messenger.convs.get(call.conversationId);
  return conv?.kind === 'group'
    ? groupCaller(convTitle(conv, messenger.people), caller)
    : caller;
}

// Call waiting: "X is calling" over the call in progress (and over the app while that call
// is minimized), with Decline and End call & answer. It is not a pop-up: it follows the
// waiting call's state and goes by itself when that call stops ringing.
function WaitingPrompt({
  top,
  waiting,
  name,
  onDecline,
  onAnswer,
}: {
  top: number;
  waiting: Waiting;
  name: string;
  onDecline: () => void;
  onAnswer: () => void;
}) {
  const {call, phase, note} = waiting;
  const checking = phase === 'checking';
  return (
    <View style={[styles.waiting, {top}, dirStyle()]} accessibilityLiveRegion="polite">
      <View style={styles.waitingHead}>
        <Ionicons name={call.video ? 'videocam' : 'call'} size={18} color="#fff" />
        <View style={{flex: 1}}>
          <Text style={styles.waitingName} numberOfLines={1}>
            {phase === 'ended' ? name : t('call.is.calling', {name})}
          </Text>
          <Text style={styles.waitingSub} numberOfLines={2}>
            {phase === 'ended'
              ? t('call.ended')
              : note || (call.video ? t('calls.incoming.video') : t('calls.incoming.voice'))}
          </Text>
        </View>
      </View>
      {phase === 'ended' ? null : (
        <View style={styles.waitingActions}>
          <Pressable
            style={[styles.waitingButton, {backgroundColor: BRAND.danger}]}
            onPress={onDecline}
            disabled={checking}
            accessibilityLabel={t('call.decline')}>
            <Text style={styles.waitingButtonText}>{t('call.decline')}</Text>
          </Pressable>
          <Pressable
            style={[styles.waitingButton, {backgroundColor: '#16a34a'}]}
            onPress={onAnswer}
            disabled={checking}
            accessibilityLabel={t('call.end.and.answer.label')}>
            {checking ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <Text style={styles.waitingButtonText}>{t('call.end.and.answer')}</Text>
            )}
          </Pressable>
        </View>
      )}
    </View>
  );
}

function Shell({s, children}: ViewProps & {children: React.ReactNode}) {
  useKeyboardClosed(!s.minimized); // the chat's keyboard never covers the call's buttons
  return (
    <View
      style={[s.minimized ? styles.barWrap : StyleSheet.absoluteFill, dirStyle()]}
      pointerEvents="box-none">
      {children}
    </View>
  );
}

function Stage({
  s,
  title,
  group,
  peer,
  status,
  onAccept,
  onDecline,
  onDeclineWithMessage,
  onHangUp,
  onMinimize,
  onClose,
  onCallAgain,
  barTop = 44,
}: ViewProps & {status: string}) {
  const pip = usePictureInPicture();
  const [people, setPeople] = useState(false);
  const [replying, setReplying] = useState(false);
  // The other side's camera is showing (one-to-one): their face isn't covered by the name.
  const [remoteVideo, setRemoteVideo] = useState(false);
  // The call's length ticks in its own small component: the screen around it (and the
  // video) isn't redrawn every second.
  const elapsed = <Elapsed s={s} status={status} />;
  // Android also has its own native screen (IncomingCallActivity) for a locked phone; with
  // the app open, the call shows here too, with Answer and Decline, as on WhatsApp.
  // The floating window is too small for buttons: just the video.
  if (pip && s.url)
    return (
      <View style={styles.root}>
        <Videos pip />
      </View>
    );
  if (s.minimized)
    return (
      <Pressable
        style={[styles.bar, {paddingTop: barTop, height: barTop + BAR}]}
        onPress={() => onMinimize(false)}>
        <Ionicons name={s.video ? 'videocam' : 'call'} size={16} color="#fff" />
        <Text style={styles.barText} numberOfLines={1}>
          {title} · {elapsed}
        </Text>
        <Text style={styles.barText}>{t('call.tap.return')}</Text>
      </Pressable>
    );
  // A group video call shows everyone in a grid; the group's name moves to the top.
  const grid = group && !!s.url && s.video;
  const members = s.call?.members ?? [];
  const joined = members.filter(m => m.state === 'joined').length;
  const showPeople = group && !!s.call && s.mode !== 'incoming';
  // One-to-one video: once the other side's picture shows, the name moves to the top.
  const cover = !grid && !!s.url && remoteVideo && s.mode === 'active';
  return (
    <SafeAreaView style={styles.root}>
      {grid ? <GroupGrid /> : s.url ? <Videos onRemoteVideo={setRemoteVideo} /> : null}
      <View style={styles.top}>
        {s.mode !== 'incoming' && !s.outcome ? (
          <Pressable
            onPress={() => onMinimize(true)}
            style={styles.round}
            accessibilityLabel={t('call.minimize')}>
            <Ionicons name="chevron-down" size={22} color="#fff" />
          </Pressable>
        ) : null}
        <View style={styles.topTitle} pointerEvents="none">
          {grid || cover ? (
            <>
              <Text style={styles.gridTitle} numberOfLines={1}>
                {title}
              </Text>
              <Text style={styles.status}>{elapsed}</Text>
            </>
          ) : null}
        </View>
        {showPeople ? (
          <Pressable
            onPress={() => setPeople(true)}
            style={styles.peopleButton}
            accessibilityLabel={t('call.people.label', {joined, n: members.length})}>
            <Ionicons name="people" size={18} color="#fff" />
            <Text style={styles.peopleCount}>
              {joined}/{members.length}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {grid || cover ? null : (
        <View style={styles.who} pointerEvents="none">
          <Avatar
            person={group ? undefined : peer}
            group={group}
            groupId={s.conversationId}
            size={96}
          />
          <Text style={styles.title}>{title}</Text>
          <Text style={[styles.status, s.outcome && styles.outcome]}>
            {elapsed}
          </Text>
          {showPeople ? (
            <Text style={styles.status}>
              {t('call.joined.count', {joined, left: members.length - joined})}
            </Text>
          ) : null}
        </View>
      )}
      {s.outcome && s.answeredAt ? <Rating callId={sessionId(s)} /> : null}
      {s.outcome ? (
        <View style={[styles.actions, styles.ltr]}>
          <View style={styles.endAction}>
            <Pressable
              style={[styles.big, {backgroundColor: 'rgba(255,255,255,0.15)'}]}
              onPress={onClose}
              accessibilityLabel={t('close')}>
              <Ionicons name="close" size={30} color="#fff" />
            </Pressable>
            <Text style={styles.endLabel}>{t('close')}</Text>
          </View>
          <View style={styles.endAction}>
            <Pressable
              style={[styles.big, {backgroundColor: '#16a34a'}]}
              onPress={onCallAgain}
              accessibilityLabel={t('call.again')}>
              <Ionicons name={s.video ? 'videocam' : 'call'} size={30} color="#fff" />
            </Pressable>
            <Text style={styles.endLabel}>{t('call.again')}</Text>
          </View>
        </View>
      ) : s.mode === 'incoming' ? (
        <>
        {onDeclineWithMessage && s.call ? (
          <Pressable
            style={styles.replyLink}
            onPress={() => setReplying(true)}
            accessibilityRole="button">
            <Ionicons name="chatbubble-ellipses" size={16} color="#fff" />
            <Text style={styles.replyText}>{t('call.reply.message')}</Text>
          </Pressable>
        ) : null}
        <View style={[styles.actions, styles.ltr]}>
          <Pressable
            style={[styles.big, {backgroundColor: BRAND.danger}]}
            onPress={onDecline}
            accessibilityLabel={t('call.decline')}>
            <Ionicons
              name="call"
              size={30}
              color="#fff"
              style={{transform: [{rotate: '135deg'}]}}
            />
          </Pressable>
          <Pressable
            style={[styles.big, {backgroundColor: '#16a34a'}]}
            onPress={onAccept}
            accessibilityLabel={t('call.answer')}>
            <Ionicons
              name={s.video ? 'videocam' : 'call'}
              size={30}
              color="#fff"
            />
          </Pressable>
        </View>
        </>
      ) : s.url ? (
        <Controls
          video={s.video}
          active={s.mode === 'active'}
          noCamera={!!s.wave}
          onHangUp={onHangUp}
        />
      ) : (
        <View style={styles.actions}>
          <Pressable
            style={[styles.big, {backgroundColor: BRAND.danger}]}
            onPress={onHangUp}
            accessibilityLabel={t('call.end')}
            testID="call-end">
            <Ionicons
              name="call"
              size={30}
              color="#fff"
              style={{transform: [{rotate: '135deg'}]}}
            />
          </Pressable>
        </View>
      )}
      {replying && s.mode === 'incoming' ? (
        <View style={styles.replySheet}>
          {quickReplies().map(text => (
            <Pressable
              key={text}
              style={styles.replyRow}
              onPress={() => {
                setReplying(false);
                feel.press();
                onDeclineWithMessage?.(text);
              }}>
              <Text style={styles.replyRowText}>{text}</Text>
            </Pressable>
          ))}
          <Pressable style={styles.replyRow} onPress={() => setReplying(false)}>
            <Text style={[styles.replyRowText, {opacity: 0.7}]}>{t('cancel')}</Text>
          </Pressable>
        </View>
      ) : null}
      {people && s.call ? (
        <Participants
          call={s.call}
          video={s.video}
          onClose={() => setPeople(false)}
        />
      ) : null}
    </SafeAreaView>
  );
}

// The call's length (or its status before it is answered), ticking every second on its own.
function Elapsed({s, status}: {s: Session; status: string}) {
  const [now, setNow] = useState(Date.now());
  const ticking = !!s.answeredAt && !s.outcome && status !== t('call.reconnecting');
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return <>{ticking ? clock((now - s.answeredAt!) / 1000) : status}</>;
}

// A group video call: everyone (me included) in a grid sized to how many are in it. One
// column for two, two up to six, three after that; past what fits, the grid scrolls.
// Someone without their camera on shows as their photo and name.
function GroupGrid() {
  const messenger = useMaybeMessenger();
  const side = useFacing();
  const participants = useParticipants();
  const speaking = new Set(useSpeakingParticipants().map(p => p.identity));
  const cameras = useTracks([Track.Source.Camera], {
    onlySubscribed: false,
  }).filter(isTrackReference);
  const [area, setArea] = useState({width: 0, height: 0});
  // Only the tiles on screen play video (a big call scrolls): the phone decodes a handful
  // of pictures, not everyone's.
  const [offset, setOffset] = useState(0);
  const n = Math.max(participants.length, 1);
  const cols = n <= 2 ? 1 : n <= 6 ? 2 : 3;
  const rows = Math.ceil(n / cols);
  const width = area.width / cols;
  const fits = area.height / rows;
  const height = Math.max(fits, width * 0.9);
  return (
    <View
      style={styles.grid}
      onLayout={e =>
        setArea({
          width: e.nativeEvent.layout.width,
          height: e.nativeEvent.layout.height,
        })
      }>
      {area.width ? (
        <ScrollView
          contentContainerStyle={styles.gridInner}
          scrollEnabled={height > fits}
          scrollEventThrottle={200}
          onScroll={e => setOffset(e.nativeEvent.contentOffset.y)}>
          {participants.map((p, i) => {
            const row = Math.floor(i / cols);
            const onScreen =
              (row + 1) * height > offset && row * height < offset + area.height;
            const camera = onScreen && cameras.find(
              tr =>
                tr.participant.identity === p.identity && !tr.publication.isMuted,
            );
            const person = messenger
              ? personOf(messenger.people, p.identity)
              : undefined;
            const name = p.isLocal
              ? t('you')
              : person?.name || p.name || p.identity;
            return (
              <View
                key={p.identity}
                style={[
                  styles.tile,
                  {width, height},
                  speaking.has(p.identity) && styles.tileSpeaking,
                ]}>
                {camera ? (
                  <VideoTrack
                    trackRef={camera}
                    style={StyleSheet.absoluteFill}
                    objectFit="cover"
                    mirror={p.isLocal && side === 'user'}
                  />
                ) : (
                  <View style={styles.tileEmpty}>
                    <Avatar person={person} size={Math.min(72, width / 2.5)} />
                  </View>
                )}
                <Text style={styles.tileName} numberOfLines={1}>
                  {name}
                </Text>
              </View>
            );
          })}
        </ScrollView>
      ) : null}
    </View>
  );
}

// Everyone the group call rang: who is in it, who isn't and why, with Ring again for
// anyone not in it. The list follows the call live.
function Participants({
  call,
  video,
  onClose,
}: {
  call: Call;
  video: boolean;
  onClose: () => void;
}) {
  const messenger = useMaybeMessenger();
  const me = messenger?.me;
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const order = {joined: 0, ringing: 1, missed: 2, declined: 3, left: 4};
  const rows = [...call.members].sort(
    (a, b) =>
      order[a.state] - order[b.state] ||
      (a.user === me ? -1 : b.user === me ? 1 : 0) ||
      (messenger ? personOf(messenger.people, a.user).name : a.user).localeCompare(
        messenger ? personOf(messenger.people, b.user).name : b.user,
      ),
  );
  const joined = rows.filter(m => m.state === 'joined').length;
  const ringable = rows.filter(
    m => m.user !== me && m.state !== 'joined' && m.state !== 'ringing',
  );
  async function ringAgain(users: string[]) {
    if (!users.length) return;
    setBusy(prev => new Set([...prev, ...users]));
    try {
      const result = await relay<{rung?: string[]}>('calls.start', {
        conversationId: call.conversationId,
        video,
        invite: users,
      });
      if (result?.rung && !result.rung.length)
        Alert.alert(t('call.ring.again'), t('call.already.ringing'));
    } catch (error: any) {
      Alert.alert(t('call.ring.again'), error?.message || t('call.ring.failed'));
    } finally {
      setBusy(prev => {
        const next = new Set(prev);
        users.forEach(u => next.delete(u));
        return next;
      });
    }
  }
  const label = {
    joined: t('call.state.joined'),
    ringing: t('call.ringing'),
    missed: t('call.state.missed'),
    declined: t('call.declined'),
    left: t('call.state.left'),
  };
  return (
    <View style={styles.sheetWrap}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
      <View style={styles.sheet}>
        <View style={styles.sheetHead}>
          <View style={{flex: 1}}>
            <Text style={styles.sheetTitle}>{t('call.people.title')}</Text>
            <Text style={styles.sheetSub}>
              {t('call.called.count', {
                joined,
                left: rows.length - joined,
                n: rows.length,
              })}
            </Text>
          </View>
          <Pressable onPress={onClose} accessibilityLabel={t('close')}>
            <Ionicons name="close" size={24} color="#111" />
          </Pressable>
        </View>
        {ringable.length ? (
          <Pressable
            style={styles.ringAll}
            onPress={() =>
              Alert.alert(
                t('call.ring.everyone.q'),
                t('call.ring.everyone.body', {n: ringable.length}),
                [
                  {text: t('cancel'), style: 'cancel'},
                  {
                    text: t('call.ring'),
                    onPress: () => ringAgain(ringable.map(m => m.user)),
                  },
                ],
              )
            }>
            <Ionicons name="notifications" size={16} color="#fff" />
            <Text style={styles.ringAllText}>
              {t('call.ring.everyone', {n: ringable.length})}
            </Text>
          </Pressable>
        ) : null}
        <FlatList
          data={rows}
          keyExtractor={m => m.user}
          renderItem={({item: m}) => {
            const person = messenger
              ? personOf(messenger.people, m.user)
              : {user: m.user, name: m.user};
            const canRing =
              m.user !== me && m.state !== 'joined' && m.state !== 'ringing';
            return (
              <View style={styles.personRow}>
                <Avatar person={person} size={38} />
                <View style={{flex: 1}}>
                  <Text style={styles.personName} numberOfLines={1}>
                    {person.name}
                    {m.user === me ? t('call.you.suffix') : ''}
                  </Text>
                  <Text
                    style={[
                      styles.personState,
                      m.state === 'joined' && {color: '#16a34a'},
                    ]}>
                    {label[m.state]}
                  </Text>
                </View>
                {canRing ? (
                  <Pressable
                    style={[styles.ringOne, busy.has(m.user) && {opacity: 0.5}]}
                    disabled={busy.has(m.user)}
                    onPress={() => ringAgain([m.user])}
                    accessibilityLabel={t('call.ring.person.again', {name: person.name})}>
                    {busy.has(m.user) ? (
                      <ActivityIndicator size="small" color="#fff" />
                    ) : (
                      <Ionicons name="call" size={14} color="#fff" />
                    )}
                    <Text style={styles.ringOneText}>{t('call.ring')}</Text>
                  </Pressable>
                ) : null}
              </View>
            );
          }}
        />
      </View>
    </View>
  );
}

// Everyone else's camera fills the screen (split for groups); mine sits in a corner, and
// can be dragged to any other corner.
function Videos({
  pip = false,
  onRemoteVideo,
}: {
  pip?: boolean;
  onRemoteVideo?: (showing: boolean) => void;
}) {
  const side = useFacing();
  const tracks = useTracks([Track.Source.Camera], {
    onlySubscribed: false,
  }).filter(isTrackReference);
  const remote = tracks.filter(
    tr => !tr.participant.isLocal && !tr.publication.isMuted,
  );
  const local = tracks.find(
    tr => tr.participant.isLocal && !tr.publication.isMuted,
  );
  const showing = remote.length > 0;
  useEffect(() => {
    onRemoteVideo?.(showing);
  }, [showing, onRemoteVideo]);
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        {remote.map(tr => (
          <VideoTrack
            key={tr.participant.identity}
            trackRef={tr}
            style={{flex: 1, backgroundColor: '#000'}}
            // The whole picture, with bars: a laptop's wide picture filling an upright
            // phone cut off most of it and looked zoomed in.
            objectFit="contain"
          />
        ))}
      </View>
      {local && !pip ? (
        <SelfView>
          <VideoTrack
            trackRef={local}
            style={StyleSheet.absoluteFill}
            objectFit="cover"
            mirror={side === 'user'}
            zOrder={1}
          />
        </SelfView>
      ) : null}
    </View>
  );
}

// My own picture: in a corner clear of the top buttons and the call controls, sized for
// the screen's shape (upright or sideways), dragged to whichever corner is free.
type Corner = {right: boolean; bottom: boolean};
function SelfView({children}: {children: React.ReactNode}) {
  const {width, height} = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const landscape = width > height;
  const w = landscape ? 160 : 110;
  const h = landscape ? 110 : 160;
  const margin = 14;
  const top = insets.top + 76;
  const bottom = height - insets.bottom - 130 - h;
  const left = insets.left + margin;
  const right = width - insets.right - margin - w;
  const [corner, setCorner] = useState<Corner>({right: !isRTL(), bottom: false});
  const spot = (c: Corner) => ({
    x: c.right ? right : left,
    y: c.bottom ? Math.max(top, bottom) : top,
  });
  const pos = useRef(new Animated.ValueXY(spot(corner))).current;
  const latest = useRef({corner, spot});
  latest.current = {corner, spot};
  // The screen turned or resized: back into the same corner.
  useEffect(() => {
    pos.setValue(spot(corner));
  }, [width, height, insets.top, insets.bottom]); // eslint-disable-line react-hooks/exhaustive-deps
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) + Math.abs(g.dy) > 4,
        onPanResponderMove: (_, g) => {
          const from = latest.current.spot(latest.current.corner);
          pos.setValue({x: from.x + g.dx, y: from.y + g.dy});
        },
        onPanResponderRelease: (_, g) => {
          const {corner: was, spot: at} = latest.current;
          const from = at(was);
          const x = from.x + g.dx + w / 2;
          const y = from.y + g.dy + h / 2;
          const next = {right: x > width / 2, bottom: y > height / 2};
          setCorner(next);
          Animated.spring(pos, {toValue: at(next), useNativeDriver: false}).start();
        },
      }),
    [pos, w, h, width, height],
  );
  return (
    <Animated.View
      {...pan.panHandlers}
      style={[
        styles.self,
        {width: w, height: h, left: pos.x, top: pos.y},
      ]}>
      {children}
    </Animated.View>
  );
}

function Controls({
  video,
  active,
  noCamera,
  onHangUp,
}: {
  video: boolean;
  active: boolean;
  // A Wave call: the phone side has no video.
  noCamera?: boolean;
  onHangUp: () => void;
}) {
  const {localParticipant, isMicrophoneEnabled, isCameraEnabled, cameraTrack} =
    useLocalParticipant();
  const remoteCount = useRemoteParticipants().length;
  // iPhone: where the sound really goes (AirPods, a car, the speaker), from the phone.
  const [phoneRoute, setPhoneRoute] = useState<AudioRoute | null>(() =>
    callKit.audioRoute(),
  );
  useEffect(() => callKit.onAudioRoute(setPhoneRoute), []);
  const [speakerChoice, setSpeaker] = useState(video);
  const speaker = phoneRoute ? phoneRoute.output === 'speaker' : speakerChoice;
  const remoteVideo = useTracks([Track.Source.Camera]).some(
    tr => isTrackReference(tr) && !tr.participant.isLocal && !tr.publication.isMuted,
  );
  const [flipping, setFlipping] = useState(false);
  const [touchUp, setTouchUp] = useState(touchUpChoice);
  const side = useFacing();
  const camera = cameraTrack?.track as LocalVideoTrack | undefined;
  useEffect(() => {
    setFacing('user');
  }, []); // each call starts on the front camera
  async function flip() {
    if (!camera || flipping) return;
    feel.tap();
    const next: Facing = side === 'user' ? 'environment' : 'user';
    setFlipping(true);
    try {
      await camera.restartTrack({facingMode: next, ...CAMERA});
      setFacing(next);
    } catch {
      Alert.alert(t('call.camera'), t('call.camera.switch.failed'));
    } finally {
      setFlipping(false);
    }
  }

  // Speaker or earpiece. The phone's own call handling (Telecom on Android, CallKit on
  // iPhone) resets the route when the call is answered and when someone joins, so a
  // choice made while it was still ringing is put back then.
  const chosen = useRef<boolean | null>(null);
  const route = useCallback(
    async (on: boolean) => {
      const output =
        Platform.OS === 'ios'
          ? on
            ? 'force_speaker'
            : 'default'
          : on
          ? 'speaker'
          : 'earpiece';
      await AudioSession.selectAudioOutput(output).catch(error =>
        reportEvent(`speaker switch failed: ${error?.message ?? error}`),
      );
      nativeCalls.setSpeaker(on);
      // On the speaker the phone isn't at the ear: keep the screen on.
      if (!video) nativeCalls.setProximity(!on);
    },
    [video],
  );
  async function toggleSpeaker() {
    feel.tap();
    // AirPods, a headset or a car connected: the phone's own list of outputs to pick from.
    if (Platform.OS === 'ios' && phoneRoute?.external) {
      await AudioSession.showAudioRoutePicker().catch(() => {});
      return;
    }
    if (Platform.OS === 'android') {
      const outputs = await AudioSession.getAudioOutputs().catch(() => [] as string[]);
      if (outputs.includes('bluetooth') || outputs.includes('headset')) {
        const names: Record<string, StringKey> = {
          speaker: 'call.output.speaker',
          earpiece: 'call.output.phone',
          headset: 'call.output.headset',
          bluetooth: 'call.output.bluetooth',
        };
        Alert.alert(t('call.output.title'), undefined, [
          ...outputs
            .filter(o => names[o])
            .map(o => ({
              text: t(names[o]),
              onPress: () => {
                chosen.current = o === 'speaker';
                setSpeaker(o === 'speaker');
                AudioSession.selectAudioOutput(o).catch(() => {});
                nativeCalls.setSpeaker(o === 'speaker');
                if (!video) nativeCalls.setProximity(o === 'earpiece');
              },
            })),
          {text: t('cancel'), style: 'cancel' as const},
        ]);
        return;
      }
    }
    const next = !speaker;
    chosen.current = next;
    setSpeaker(next);
    await route(next);
  }
  // A voice call where a camera comes on (mine or theirs): the phone is no longer held to
  // the ear, so the sound moves to the speaker (unless the person chose otherwise) and the
  // screen stays lit.
  const seeing = video || isCameraEnabled || remoteVideo;
  useEffect(() => {
    if (video) return;
    if (seeing) {
      if (chosen.current === null && !speaker) {
        chosen.current = true;
        setSpeaker(true);
        void route(true);
      }
      nativeCalls.setProximity(false);
    } else nativeCalls.setProximity(!speaker);
  }, [seeing]); // eslint-disable-line react-hooks/exhaustive-deps
  const speakerIcon =
    phoneRoute?.output === 'bluetooth'
      ? 'bluetooth'
      : phoneRoute?.output === 'headphones'
      ? 'headset'
      : phoneRoute?.output === 'car'
      ? 'car'
      : 'volume-high';
  useEffect(() => {
    if (chosen.current === null || (!active && !remoteCount)) return;
    const on = chosen.current;
    const timer = setTimeout(() => route(on), 500);
    return () => clearTimeout(timer);
  }, [active, remoteCount, route]);

  // Touch up: the camera carries the "dm-beauty" effect, switched on and off natively;
  // a new camera track (switched camera, camera back on) gets it again.
  useEffect(() => {
    nativeCalls.setBeauty(touchUp);
  }, [touchUp]);
  useEffect(() => {
    if (!nativeCalls.beautyAvailable || !camera) return;
    const apply = () => {
      try {
        (camera.mediaStreamTrack as any)?._setVideoEffects?.(['dm-beauty']);
      } catch (error: any) {
        reportEvent(`touch up failed: ${error?.message ?? error}`);
      }
    };
    apply();
    camera.on(TrackEvent.Restarted, apply);
    camera.on(TrackEvent.Unmuted, apply);
    return () => {
      camera.off(TrackEvent.Restarted, apply);
      camera.off(TrackEvent.Unmuted, apply);
    };
  }, [camera]);
  function toggleTouchUp() {
    feel.tap();
    const next = !touchUp;
    touchUpChoice = next;
    setTouchUp(next);
    AsyncStorage.setItem(TOUCH_UP_KEY, next ? '1' : '0').catch(() => {});
  }
  const button = (
    icon: React.ComponentProps<typeof Ionicons>['name'],
    label: string,
    on: boolean,
    press: () => void,
  ) => (
    <Pressable
      style={[styles.ctl, on && styles.ctlOn]}
      onPress={press}
      accessibilityLabel={label}>
      <Ionicons name={icon} size={24} color={on ? BRAND.navy : '#fff'} />
    </Pressable>
  );
  return (
    <>
    {!isMicrophoneEnabled ? (
      <View style={styles.mutedPill} pointerEvents="none" accessibilityLiveRegion="polite">
        <Ionicons name="mic-off" size={14} color="#fff" />
        <Text style={styles.mutedText}>{t('call.you.muted')}</Text>
      </View>
    ) : null}
    <View style={styles.controls}>
      {button(
        isMicrophoneEnabled ? 'mic' : 'mic-off',
        t('call.microphone'),
        !isMicrophoneEnabled,
        () => {
          // Muting now (the microphone is on): the low click; unmuting: the high one.
          feel.mute(isMicrophoneEnabled);
          localParticipant
            .setMicrophoneEnabled(!isMicrophoneEnabled)
            .catch(() => {});
        },
      )}
      {noCamera
        ? null
        : button(
            isCameraEnabled ? 'videocam' : 'videocam-off',
            t('call.camera'),
            isCameraEnabled,
            () => {
              feel.tap();
              localParticipant
                .setCameraEnabled(!isCameraEnabled)
                .catch(() =>
                  Alert.alert(t('call.camera'), t('call.allow.camera')),
                );
            },
          )}
      {isCameraEnabled
        ? button('camera-reverse', t('call.switch.camera'), flipping, flip)
        : null}
      {isCameraEnabled && nativeCalls.beautyAvailable
        ? button('sparkles', t('call.touch.up'), touchUp, toggleTouchUp)
        : null}
      {button(speakerIcon, t('call.speaker'), speaker, toggleSpeaker)}
      <Pressable
        style={[styles.ctl, {backgroundColor: BRAND.danger}]}
        onPress={onHangUp}
        accessibilityLabel={t('call.end')}
        testID="call-end">
        <Ionicons
          name="call"
          size={24}
          color="#fff"
          style={{transform: [{rotate: '135deg'}]}}
        />
      </Pressable>
    </View>
    </>
  );
}

// "How was the call?" on an answered call's end screen: one tap, sent with the call's
// quality (callTrail.ts), so bad calls show up on the panel with what went wrong.
// A thumbs down asks what went wrong, so a bad call says why (no sound, echo…).
const WHY = ['no_sound', 'echo', 'cut', 'delay'] as const;
function Rating({callId}: {callId: string | null}) {
  const [stage, setStage] = useState<'ask' | 'why' | 'done'>('ask');
  const rate = (how: 'good' | 'bad') => {
    feel.press();
    trail(callId, 'rating', how);
    setStage(how === 'bad' ? 'why' : 'done');
  };
  const why = (reason: (typeof WHY)[number]) => {
    feel.press();
    trail(callId, 'rating_why', reason);
    setStage('done');
  };
  return (
    <View style={styles.rating}>
      {stage === 'done' ? (
        <Text style={styles.ratingText}>{t('call.rate.thanks')}</Text>
      ) : stage === 'why' ? (
        <>
          <Text style={styles.ratingText}>{t('call.rate.why')}</Text>
          <View style={styles.reasonRow}>
            {WHY.map(reason => (
              <Pressable key={reason} style={styles.reasonChip} onPress={() => why(reason)}>
                <Text style={styles.reasonText}>{t(`call.rate.why.${reason}`)}</Text>
              </Pressable>
            ))}
          </View>
        </>
      ) : (
        <>
          <Text style={styles.ratingText}>{t('call.rate')}</Text>
          <View style={styles.ratingRow}>
            <Pressable
              style={styles.ratingButton}
              onPress={() => rate('good')}
              accessibilityLabel={t('call.rate.good')}>
              <Ionicons name="thumbs-up" size={22} color="#fff" />
            </Pressable>
            <Pressable
              style={styles.ratingButton}
              onPress={() => rate('bad')}
              accessibilityLabel={t('call.rate.bad')}>
              <Ionicons name="thumbs-down" size={22} color="#fff" />
            </Pressable>
          </View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  mutedPill: {
    position: 'absolute',
    bottom: 124,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(217,45,32,0.9)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
  },
  mutedText: {color: '#fff', fontSize: 13, fontWeight: '600'},
  weakPill: {
    position: 'absolute',
    bottom: 160,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(181,71,8,0.9)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
  },
  reasonRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
    maxWidth: 320,
  },
  reasonChip: {
    backgroundColor: 'rgba(255,255,255,0.16)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 16,
  },
  reasonText: {color: '#fff', fontSize: 14},
  replyLink: {
    position: 'absolute',
    bottom: 170,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  replyText: {color: '#fff', fontSize: 15},
  replySheet: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 40,
    borderRadius: 16,
    backgroundColor: '#1f2c34',
    paddingVertical: 6,
  },
  replyRow: {paddingVertical: 14, paddingHorizontal: 18},
  replyRowText: {color: '#fff', fontSize: 16},
  rating: {position: 'absolute', bottom: 190, alignSelf: 'center', alignItems: 'center'},
  ratingText: {color: '#fff', fontSize: 15, marginBottom: 10},
  ratingRow: {flexDirection: 'row', gap: 24},
  ratingButton: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.15)',
  },
  root: {flex: 1, backgroundColor: '#0b141a'},
  top: {flexDirection: 'row', padding: 12, minHeight: 64},
  round: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  who: {alignItems: 'center', gap: 10, marginTop: 30},
  title: {
    color: '#fff',
    fontSize: 24,
    fontWeight: '700',
    textAlign: 'center',
    paddingHorizontal: 20,
  },
  status: {color: '#aebac1', fontSize: 15},
  // "No answer", "Declined", "Busy": the call is over.
  outcome: {color: '#fff', fontSize: 17, fontWeight: '600'},
  waiting: {
    position: 'absolute',
    left: 12,
    right: 12,
    backgroundColor: '#1f2c33',
    borderRadius: 16,
    padding: 14,
    gap: 12,
    elevation: 12,
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 12,
    shadowOffset: {width: 0, height: 4},
    zIndex: 1000,
  },
  waitingHead: {flexDirection: 'row', alignItems: 'center', gap: 10},
  waitingName: {color: '#fff', fontSize: 16, fontWeight: '700'},
  waitingSub: {color: '#aebac1', fontSize: 13, marginTop: 2},
  waitingActions: {flexDirection: 'row', gap: 10},
  waitingButton: {
    flex: 1,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
  },
  waitingButtonText: {color: '#fff', fontWeight: '700', fontSize: 14},
  actions: {
    position: 'absolute',
    bottom: 60,
    left: 0,
    right: 0,
    flexDirection: 'row',
    justifyContent: 'space-evenly',
  },
  big: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  controls: {
    position: 'absolute',
    bottom: 40,
    left: 16,
    right: 16,
    flexDirection: 'row',
    justifyContent: 'space-evenly',
    backgroundColor: 'rgba(0,0,0,0.35)',
    borderRadius: 40,
    paddingVertical: 12,
  },
  // Six buttons on a video call (with Touch up) still fit a 360-wide phone.
  ctl: {
    width: 50,
    height: 50,
    borderRadius: 25,
    backgroundColor: 'rgba(255,255,255,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ctlOn: {backgroundColor: '#fff'},
  // Decline on the left and Answer on the right in both languages, as on the phone's own
  // incoming-call screen.
  ltr: {direction: 'ltr'},
  // Placed and sized by SelfView (draggable to any corner).
  self: {
    position: 'absolute',
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: '#000',
  },
  endAction: {alignItems: 'center', gap: 8},
  endLabel: {color: '#fff', fontSize: 13},
  barWrap: {position: 'absolute', top: 0, left: 0, right: 0},
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#16a34a',
    paddingHorizontal: 14,
  },
  barText: {color: '#fff', fontWeight: '600', flexShrink: 1},
  topTitle: {flex: 1, alignItems: 'center', paddingHorizontal: 8},
  gridTitle: {color: '#fff', fontSize: 17, fontWeight: '700'},
  peopleButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 40,
    paddingHorizontal: 12,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.15)',
  },
  peopleCount: {color: '#fff', fontWeight: '700'},
  grid: {
    position: 'absolute',
    top: 72,
    bottom: 116,
    left: 0,
    right: 0,
  },
  gridInner: {flexDirection: 'row', flexWrap: 'wrap'},
  tile: {
    borderWidth: 2,
    borderColor: '#0b141a',
    backgroundColor: '#1f2c33',
    overflow: 'hidden',
  },
  tileSpeaking: {borderColor: '#16a34a'},
  tileEmpty: {flex: 1, alignItems: 'center', justifyContent: 'center'},
  tileName: {
    position: 'absolute',
    start: 6,
    bottom: 6,
    end: 6,
    color: '#fff',
    fontSize: 12,
    fontWeight: '600',
    textShadowColor: 'rgba(0,0,0,0.8)',
    textShadowRadius: 3,
  },
  sheetWrap: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  sheet: {
    maxHeight: '80%',
    backgroundColor: '#fff',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    paddingBottom: 24,
  },
  sheetHead: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#e5e7eb',
  },
  sheetTitle: {fontSize: 17, fontWeight: '700', color: '#111'},
  sheetSub: {fontSize: 13, color: '#6b7280', marginTop: 2},
  ringAll: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    margin: 12,
    paddingVertical: 11,
    borderRadius: 10,
    backgroundColor: BRAND.navy,
  },
  ringAllText: {color: '#fff', fontWeight: '700'},
  personRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 9,
  },
  personName: {fontSize: 15, fontWeight: '600', color: '#111'},
  personState: {fontSize: 12, color: '#6b7280', marginTop: 1},
  ringOne: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 16,
    backgroundColor: '#16a34a',
  },
  ringOneText: {color: '#fff', fontWeight: '700', fontSize: 13},
});
