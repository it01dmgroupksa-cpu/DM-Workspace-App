import {useEffect, useState, useSyncExternalStore} from 'react';
import {Platform, type ViewToken} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  createAudioPlayer,
  setAudioModeAsync,
  type AudioPlayer,
  type AudioStatus,
} from 'expo-audio';
import {relay} from './api';
import {nativeCalls} from './nativeCalls';
import {transient} from './outbox';
import type {FileInfo, Message} from './types';

// Voice notes play here, in one player for the whole app, not in their bubbles: a note keeps
// playing while the chat scrolls (the list unmounts bubbles far from view) and after leaving
// the chat. Bubbles and the "now playing" bar only show and control it. One note at a time;
// when it ends, the voice note right after it in the chat plays next, as in WhatsApp.
//
// Earpiece: Android and iPhone can play through the earpiece (expo-audio's
// shouldRouteThroughEarpiece; iPhone needs the record-capable session for it, nothing is
// recorded). The person can pick speaker or earpiece on the playing note. It also switches
// by itself: held to the ear, a playing note moves to the earpiece (the screen goes dark),
// and back to the speaker when lowered (raise to listen: DmCallKit's proximity sensor on
// iPhone, DmCallsModule.watchProximity on Android builds from versionCode 4). On Android the
// screen goes dark at the ear while the earpiece is on (the call screen's proximity lock,
// DmCallsModule.setProximity).
//
// During a call a note plays too, quietly through the call's own audio (whatever the call
// uses: earpiece, speaker, AirPods); the call's audio settings are left alone.

export const RATES = [1, 1.5, 2];

export type NowPlaying = {
  id: string;
  conversationId: string;
  sender: string;
  playing: boolean;
  // Wanted playing, but still loading or buffering.
  loading: boolean;
  position: number;
  duration: number;
  rate: number;
  earpiece: boolean;
  // It could not be played, even with a fresh link.
  failed: boolean;
};

// What the signed-in Messenger (store.tsx) gives the player. freshFile is the store's new
// signed link for a message's file (links last an hour); without it, the chat page around
// the note is asked for one.
export type VoiceSource = {
  me: string;
  thread: (conversationId: string) => {list: Message[]};
  receive: (m: Message) => void;
  freshFile?: (m: Message) => Promise<FileInfo | null | undefined>;
};

let source: VoiceSource | null = null;
let now: NowPlaying | null = null;
let note: Message | null = null;
let player: AudioPlayer | null = null;
// The person wants it playing; the player confirms a moment later.
let wanted = false;
let wasPlaying = false;
let refreshed = false;
// Speed carries over from note to note, as in WhatsApp.
let rate = 1;
let earpiece = false;
let routed = false; // our earpiece audio mode is on
let holdingProximity = false;
let inCall = false;
// Raise to listen: the proximity sensor is watched while a note plays; `autoEar` is set
// when the earpiece was chosen by the sensor, not the person.
let stopRaise: (() => void) | null = null;
let autoEar = false;
function raiseToListen(on: boolean) {
  const listen = nativeCalls.onProximity;
  if (!listen) return;
  if (on && !stopRaise) {
    nativeCalls.watchProximity(true);
    stopRaise = listen(near => {
      if (near && !earpiece) {
        autoEar = true;
        setEarpiece(true);
      } else if (!near && autoEar) {
        autoEar = false;
        setEarpiece(false);
      }
    });
  } else if (!on && stopRaise) {
    stopRaise();
    stopRaise = null;
    nativeCalls.watchProximity(false);
    if (autoEar) {
      autoEar = false;
      earpiece = false;
      emit({earpiece: false});
    }
  }
}
// The notes whose bubbles are on screen in the open chat (ChatScreen's list).
let onScreen = new Set<string>();
const listeners = new Set<() => void>();

function emit(patch?: Partial<NowPlaying>) {
  if (now && patch) now = {...now, ...patch};
  listeners.forEach(fn => fn());
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

// ---------- what bubbles show ----------

// The voice note right after this one in the same chat, when the very next message is one:
// a run of notes plays in a row and stops at anything else.
export function nextNote(list: Message[], id: string) {
  const i = list.findIndex(m => m.id === id);
  const next = i >= 0 ? list[i + 1] : undefined;
  return next &&
    next.kind === 'voice' &&
    !next.deleted &&
    !next.pending &&
    !next.failed &&
    next.file?.url
    ? next
    : null;
}
// My note's microphone turns blue once the other person played it; in a group, once
// everyone else has (like read ticks). null: the panel doesn't say (older notes or panel).
export function playedByOthers(m: Message, me: string, memberCount: number) {
  if (!m.played) return null;
  const others = new Set(m.played.filter(p => p.user !== me).map(p => p.user))
    .size;
  return others > 0 && others >= Math.max(1, memberCount - 1);
}
// Someone else's note I haven't played yet: it shows a dot.
export function unplayed(m: Message, me: string) {
  return m.sender !== me && !!m.played && !m.played.some(p => p.user === me);
}

// ---------- lengths ----------
// The panel sends file.duration for new notes. Older ones are measured once (on first play,
// or one at a time as they show) and remembered on the phone.
const DURATIONS_KEY = 'messenger.voiceDurations';
const durations = new Map<string, number>();
let durationsLoaded = false;
let durationsTimer: ReturnType<typeof setTimeout> | null = null;
const valid = (s: unknown): s is number =>
  typeof s === 'number' && Number.isFinite(s) && s > 0;

export function durationOf(m: Message) {
  const known = m.file?.duration;
  if (valid(known)) return known;
  return durations.get(m.id) || 0;
}
function remember(id: string, seconds: number) {
  if (!valid(seconds) || Math.abs((durations.get(id) || 0) - seconds) < 0.5)
    return;
  durations.set(id, seconds);
  if (!durationsTimer)
    durationsTimer = setTimeout(() => {
      durationsTimer = null;
      AsyncStorage.setItem(
        DURATIONS_KEY,
        JSON.stringify([...durations].slice(-500)),
      ).catch(() => {});
    }, 2000);
  emit();
}
async function loadDurations() {
  if (durationsLoaded) return;
  durationsLoaded = true;
  try {
    const saved = JSON.parse(
      (await AsyncStorage.getItem(DURATIONS_KEY)) || '[]',
    ) as [string, number][];
    for (const [id, s] of saved)
      if (typeof id === 'string' && valid(s) && !durations.has(id))
        durations.set(id, s);
    emit();
  } catch {
    /* measured again when shown */
  }
}

// Measuring: one note at a time, the latest asked first, at most 30 waiting. A player per
// bubble at once would load dozens of files together.
const waiting: Message[] = [];
let measuring = false;
export function measure(m: Message) {
  if (durationOf(m) || !m.file?.url || waiting.some(x => x.id === m.id))
    return () => {};
  waiting.push(m);
  if (waiting.length > 30) waiting.shift();
  measureNext();
  return () => {
    const i = waiting.indexOf(m);
    if (i >= 0) waiting.splice(i, 1);
  };
}
async function measureNext() {
  if (measuring) return;
  measuring = true;
  try {
    while (waiting.length) {
      const m = waiting.pop()!;
      if (!durationOf(m) && now?.id !== m.id) await measureOne(m);
    }
  } finally {
    measuring = false;
  }
}
function measureOne(m: Message) {
  return new Promise<void>(resolve => {
    let probe: AudioPlayer | null = null;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearInterval(check);
      clearTimeout(limit);
      try {
        probe?.remove();
      } catch {
        /* already gone */
      }
      resolve();
    };
    const check = setInterval(() => {
      try {
        if (probe && valid(probe.duration)) {
          remember(m.id, probe.duration);
          finish();
        }
      } catch {
        finish();
      }
    }, 250);
    const limit = setTimeout(finish, 8000); // an expired link or no network: try another time
    try {
      probe = createAudioPlayer({uri: m.file!.url!}, {updateInterval: 1000});
    } catch {
      finish();
    }
  });
}

// ---------- audio route ----------
// While a note plays: the earpiece if chosen (and the screen dark at the ear on Android),
// the speaker otherwise. When it stops, an earpiece mode is undone (Android otherwise stays
// in call mode). Never during a call: the call owns the audio then.
async function route(active: boolean) {
  if (inCall) return;
  const ear = active && earpiece;
  raiseToListen(active);
  if (Platform.OS !== 'ios' && ear !== holdingProximity) {
    nativeCalls.setProximity(ear);
    holdingProximity = ear;
  }
  if (!active && !routed) return; // nothing of ours to undo
  routed = ear;
  await setAudioModeAsync({
    playsInSilentMode: true,
    // Music in other apps pauses for the note, and a phone call pauses the note.
    interruptionMode: 'doNotMix',
    allowsRecording: ear && Platform.OS === 'ios',
    shouldRouteThroughEarpiece: ear,
  }).catch(() => {});
}

// ---------- playing ----------
function drop() {
  const p = player;
  player = null;
  wasPlaying = false;
  try {
    p?.pause();
    p?.remove();
  } catch {
    /* already gone */
  }
}
function open(url: string, at: number) {
  const p = createAudioPlayer({uri: url}, {updateInterval: 250});
  player = p;
  p.addListener('playbackStatusUpdate', status => onStatus(p, status));
  try {
    p.setPlaybackRate(rate);
    if (at > 0) p.seekTo(at).catch(() => {});
    if (wanted) p.play();
  } catch {
    /* the status reports the failure */
  }
}
function onStatus(p: AudioPlayer, s: AudioStatus) {
  if (p !== player || !now || !note) return;
  if (s.error) {
    failed();
    return;
  }
  if (valid(s.duration)) remember(note.id, s.duration);
  if (s.didJustFinish) {
    finished();
    return;
  }
  // Paused or resumed by something else: another app's audio, a phone call, the app going
  // to the background and back.
  if (s.playing !== wasPlaying && !s.isBuffering) wanted = s.playing;
  wasPlaying = s.playing;
  emit({
    position: s.currentTime || 0,
    duration: durationOf(note) || now.duration,
    playing: wanted,
    loading: wanted && !s.playing,
  });
}
// An expired link (they last an hour): once, with a fresh one, from where it was.
async function failed() {
  const m = note;
  if (!m || !now) return;
  const at = now.position;
  drop();
  if (!refreshed) {
    refreshed = true;
    const url = await freshUrl(m).catch(() => null);
    if (url && note === m) {
      open(url, at);
      return;
    }
  }
  if (note !== m) return;
  wanted = false;
  emit({playing: false, loading: false, failed: true});
}
async function freshUrl(m: Message) {
  const from = source;
  if (!from) return null;
  if (from.freshFile) return (await from.freshFile(m))?.url || null;
  const page = await relay<{messages: Message[]}>('messages.list', {
    conversationId: m.conversationId,
    around: m.id,
  });
  const fresh = page.messages?.find(x => x.id === m.id)?.file;
  const current = from.thread(m.conversationId).list.find(x => x.id === m.id);
  // The chat keeps the new link too, so the next play starts right away.
  if (fresh?.url && current && from === source)
    from.receive({...current, file: {...current.file, ...fresh}});
  return fresh?.url || null;
}
function finished() {
  const m = note;
  if (!m) return;
  const next = source
    ? nextNote(source.thread(m.conversationId).list, m.id)
    : null;
  if (next) start(next, 0, true); // speed and earpiece carry on
  else close();
}
async function start(m: Message, at: number, play: boolean) {
  const url = m.file?.url;
  if (!url) return;
  drop();
  note = m;
  refreshed = false;
  wanted = play;
  now = {
    id: m.id,
    conversationId: m.conversationId,
    sender: m.sender,
    playing: play,
    loading: play,
    position: at,
    duration: durationOf(m),
    rate,
    earpiece,
    failed: false,
  };
  emit();
  if (play) {
    await route(true);
    if (note !== m) return; // another note was tapped meanwhile
    markPlayed(m);
  }
  open(url, at);
}

// Play or pause this note (its bubble's button).
export function toggle(m: Message) {
  if (now?.id === m.id && !now.failed)
    return now.playing ? pause() : resume();
  start(m, 0, true);
}
export function pause() {
  if (!now) return;
  wanted = false;
  try {
    player?.pause();
  } catch {
    /* already gone */
  }
  emit({playing: false, loading: false});
  route(false);
}
export async function resume() {
  if (!now || !note) return;
  if (!player || now.failed) return start(note, now.position, true);
  wanted = true;
  emit({playing: true});
  await route(true);
  if (!wanted || !player) return;
  markPlayed(note);
  try {
    player.play();
  } catch {
    /* the status reports it */
  }
}
// Seek within a note: a fraction (0–1) of its length. A note that isn't the current one
// becomes current, paused there.
export function seek(m: Message, fraction: number) {
  const length = (now?.id === m.id && now.duration) || durationOf(m);
  if (!length) return;
  const at = Math.max(0, Math.min(1, fraction)) * length;
  if (now?.id === m.id && player) {
    player.seekTo(at).catch(() => {});
    emit({position: at});
  } else start(m, at, false);
}
export function cycleRate() {
  rate = RATES[(RATES.indexOf(rate) + 1) % RATES.length];
  try {
    player?.setPlaybackRate(rate);
  } catch {
    /* applied on the next note */
  }
  emit({rate});
}
export function setEarpiece(on: boolean) {
  earpiece = on;
  emit({earpiece: on});
  if (now?.playing) route(true);
}
// Stop and forget the current note (the bar's ✕, a recording starting, signing out).
export async function close() {
  drop();
  note = null;
  now = null;
  wanted = false;
  earpiece = false; // the next note starts on the speaker
  emit();
  await route(false);
}
// A call started or ended (calls.tsx). A playing note pauses, and none starts until it
// ends: the note's audio settings would take the call off the earpiece.
export function setInCall(value: boolean) {
  if (value === inCall) return;
  if (value) {
    if (now?.playing) {
      wanted = false;
      try {
        player?.pause();
      } catch {
        /* already gone */
      }
      emit({playing: false, loading: false});
    }
    raiseToListen(false);
    if (holdingProximity) nativeCalls.setProximity(false);
    holdingProximity = false;
    routed = false; // the call sets its own audio mode
  }
  inCall = value;
}
// The open chat's visible notes, so the bar shows only when the playing note scrolled away.
function setOnScreen(ids: string[]) {
  const before = !!now && onScreen.has(now.id);
  onScreen = new Set(ids);
  if (!!now && onScreen.has(now.id) !== before) emit();
}

// ---------- played ----------
// The first play of someone else's note tells the panel (messages.played), so the sender's
// microphone turns blue. Shown at once here; the call is retried later when offline, and
// dropped when refused (an older panel or ERP script, a note that's gone).
const queue = new Set<string>();
let flushing = false;
let retry: ReturnType<typeof setTimeout> | null = null;
const queueKey = (me: string) => `messenger.voicePlayed.${me}`;

function markPlayed(m: Message) {
  const from = source;
  if (!from || m.sender === from.me || !m.played) return;
  if (m.played.some(p => p.user === from.me)) return;
  const current =
    from.thread(m.conversationId).list.find(x => x.id === m.id) || m;
  if (current.played?.some(p => p.user === from.me)) return;
  const played = [
    ...(current.played || []),
    {user: from.me, at: new Date().toISOString()},
  ];
  from.receive({...current, played});
  if (note?.id === m.id) note = {...note, played};
  queue.add(m.id);
  flush();
}
function saveQueue(me: string) {
  AsyncStorage.setItem(queueKey(me), JSON.stringify([...queue])).catch(
    () => {},
  );
}
async function flush() {
  const from = source;
  if (flushing || !from) return;
  flushing = true;
  if (retry) clearTimeout(retry);
  retry = null;
  try {
    for (const id of [...queue]) {
      try {
        await relay('messages.played', {messageId: id});
        queue.delete(id);
      } catch (error) {
        if (!transient(error)) queue.delete(id);
        else break;
      }
    }
  } finally {
    flushing = false;
  }
  if (from !== source) return;
  saveQueue(from.me);
  if (queue.size) retry = setTimeout(flush, 60_000);
}

// The signed-in Messenger (index.tsx). Returns the detach for signing out.
export function attachVoice(next: VoiceSource) {
  source = next;
  loadDurations();
  AsyncStorage.getItem(queueKey(next.me))
    .then(saved => {
      if (source !== next) return;
      for (const id of JSON.parse(saved || '[]')) queue.add(String(id));
      if (queue.size) flush();
    })
    .catch(() => {});
  return () => {
    if (source !== next) return;
    close();
    source = null;
    queue.clear();
    if (retry) clearTimeout(retry);
    retry = null;
  };
}

// ---------- hooks ----------
// The current note, only for its own bubble: other bubbles don't re-render as it plays.
export function useVoiceFor(id: string) {
  return useSyncExternalStore(subscribe, () => (now?.id === id ? now : null));
}
export function useDuration(m: Message) {
  return useSyncExternalStore(subscribe, () => durationOf(m));
}
// The note for the "now playing" bar: playing or paused, and not on screen in this chat.
export function useVoiceBar(chatId?: string) {
  return useSyncExternalStore(subscribe, () =>
    now && (now.conversationId !== chatId || !onScreen.has(now.id))
      ? now
      : null,
  );
}
// For the chat's list (FlatList wants these to stay the same): which notes are on screen.
export function useNotesOnScreen<T>(idOf: (item: T) => string | undefined) {
  const [props] = useState(() => ({
    viewabilityConfig: {itemVisiblePercentThreshold: 30},
    onViewableItemsChanged: ({viewableItems}: {viewableItems: ViewToken<T>[]}) =>
      setOnScreen(
        viewableItems
          .map(v => idOf(v.item))
          .filter((id): id is string => !!id),
      ),
  }));
  useEffect(() => () => setOnScreen([]), []);
  return props;
}
