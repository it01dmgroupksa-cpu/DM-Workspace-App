// Recording a voice note, as in WhatsApp: hold the microphone to record and let go to send;
// slide left to cancel; slide up onto the lock to keep recording hands-free; in the locked
// mode, stop to listen before sending. Leaving the chat never sends: a recording in progress
// is kept as a draft of that chat (in memory) and shown to listen to when coming back.
//
// This file is the pure part: the state machine (step) and the drafts. The microphone itself
// is in recording.ts, the screen part in components/VoiceRecorder.tsx.

// The longest voice note. Nothing on the panel depends on it (the file limit is 100 MB; at
// 128 kbit/s, 15 minutes is about 15 MB).
export const MAX_SECONDS = 15 * 60;
// The recording bar warns this long before the limit.
export const WARN_SECONDS = 30;
// Shorter than this (a tap, or under a second of sound) is not sent: a hint shows instead.
export const MIN_HOLD_MS = 500;
export const MIN_SECONDS = 1;
// How far the finger slides (px): left to cancel, up to lock.
export const CANCEL_DX = 110;
export const LOCK_DY = 80;

// A recording stopped and kept to listen to before sending.
export type Draft = {
  chat: string;
  uri: string;
  // Seconds.
  duration: number;
  // The shape of the sound, 0..1 bars, for its waveform.
  levels: number[];
};

export type RecState =
  | {phase: 'idle'; hint: boolean}
  // The microphone is being opened (permission, prepare). `locked`: a screen reader is on, so
  // a tap starts hands-free recording.
  | {phase: 'starting'; chat: string; locked: boolean; pressedAt: number}
  | {phase: 'holding'; chat: string; pressedAt: number; elapsed: number}
  | {phase: 'locked'; chat: string; elapsed: number; paused: boolean}
  // Stopped from the locked mode: waiting for the file, then the preview.
  | {phase: 'stopping'; chat: string; elapsed: number}
  | {phase: 'preview'; chat: string; draft: Draft};

export type RecEvent =
  | {type: 'press'; chat: string; now: number; screenReader: boolean}
  | {type: 'started'}
  // Could not start. `granted`: the permission was only now given (the system's question took
  // the finger away), so nothing records and the hint shows.
  | {type: 'failed'; granted?: boolean}
  | {type: 'move'; dx: number; dy: number}
  | {type: 'release'; now: number}
  // The finger was taken away by the system (not lifted): keep recording, locked.
  | {type: 'lock'}
  | {type: 'progress'; elapsed: number}
  | {type: 'pause'}
  | {type: 'resume'}
  | {type: 'stop'}
  | {type: 'send'}
  | {type: 'delete'}
  | {type: 'stopped'; draft: Draft}
  // Too short to send after all (the file's own length).
  | {type: 'short'}
  | {type: 'restore'; draft: Draft}
  | {type: 'hideHint'}
  // Leaving the chat (back, another screen, the app in the background, a call): never sends.
  | {type: 'leave'}
  // The composer switched to another chat.
  | {type: 'chat'; chat: string};

export type RecEffect =
  // Open the microphone and record.
  | {type: 'start'}
  // Stop and throw the recording away.
  | {type: 'discard'}
  // Stop and send the recording to the chat.
  | {type: 'send'; chat: string}
  // Stop and keep the recording as the chat's draft (then 'stopped' shows it).
  | {type: 'keep'; chat: string}
  | {type: 'pause'}
  | {type: 'resume'}
  | {type: 'sendDraft'; draft: Draft}
  | {type: 'deleteDraft'; draft: Draft}
  // A short vibration (Android).
  | {type: 'tick'};

export const IDLE: RecState = {phase: 'idle', hint: false};

const stay = (state: RecState) => ({state, effects: [] as RecEffect[]});
const go = (state: RecState, ...effects: RecEffect[]) => ({state, effects});

// Whether the microphone is in use or a draft is shown (the composer gives way to the bar).
export const active = (s: RecState) => s.phase !== 'idle';
// Recording now (the microphone is open or opening).
export const recordingNow = (s: RecState) =>
  s.phase === 'starting' || s.phase === 'holding' || s.phase === 'locked';
// Seconds left when the limit is near, otherwise null.
export function warning(s: RecState) {
  if (s.phase !== 'holding' && s.phase !== 'locked') return null;
  const left = MAX_SECONDS - s.elapsed;
  return left <= WARN_SECONDS ? Math.max(0, Math.ceil(left)) : null;
}

export function step(
  s: RecState,
  e: RecEvent,
): {state: RecState; effects: RecEffect[]} {
  switch (e.type) {
    case 'press':
      if (s.phase !== 'idle') return stay(s);
      return go(
        {phase: 'starting', chat: e.chat, locked: e.screenReader, pressedAt: e.now},
        {type: 'start'},
      );
    case 'started':
      if (s.phase !== 'starting') return go(s, {type: 'discard'}); // let go meanwhile
      return s.locked
        ? go({phase: 'locked', chat: s.chat, elapsed: 0, paused: false}, {type: 'tick'})
        : go(
            {phase: 'holding', chat: s.chat, pressedAt: s.pressedAt, elapsed: 0},
            {type: 'tick'},
          );
    case 'failed':
      if (s.phase === 'starting') return stay({phase: 'idle', hint: !!e.granted});
      if (s.phase === 'holding' || s.phase === 'locked' || s.phase === 'stopping')
        return stay(IDLE);
      return stay(s);
    case 'move':
      if (s.phase !== 'holding') return stay(s);
      if (e.dx <= -CANCEL_DX) return go(IDLE, {type: 'discard'}, {type: 'tick'});
      if (e.dy <= -LOCK_DY)
        return go(
          {phase: 'locked', chat: s.chat, elapsed: s.elapsed, paused: false},
          {type: 'tick'},
        );
      return stay(s);
    case 'release':
      if (s.phase === 'starting')
        return s.locked ? stay(s) : go({phase: 'idle', hint: true}, {type: 'discard'});
      if (s.phase !== 'holding') return stay(s);
      if (e.now - s.pressedAt < MIN_HOLD_MS || s.elapsed < MIN_SECONDS)
        return go({phase: 'idle', hint: true}, {type: 'discard'});
      return go(IDLE, {type: 'send', chat: s.chat});
    case 'lock':
      if (s.phase === 'starting' && !s.locked) return stay({...s, locked: true});
      if (s.phase !== 'holding') return stay(s);
      return stay({phase: 'locked', chat: s.chat, elapsed: s.elapsed, paused: false});
    case 'progress': {
      if (s.phase !== 'holding' && s.phase !== 'locked') return stay(s);
      const elapsed = Math.max(s.elapsed, e.elapsed);
      // At the limit: a held recording is sent (as WhatsApp does), a locked one stops to be
      // listened to. Never silently: the warning showed for the last 30 seconds.
      if (elapsed >= MAX_SECONDS)
        return s.phase === 'holding'
          ? go(IDLE, {type: 'send', chat: s.chat})
          : go({phase: 'stopping', chat: s.chat, elapsed}, {type: 'keep', chat: s.chat});
      return elapsed === s.elapsed ? stay(s) : stay({...s, elapsed});
    }
    case 'pause':
      if (s.phase !== 'locked' || s.paused) return stay(s);
      return go({...s, paused: true}, {type: 'pause'});
    case 'resume':
      if (s.phase !== 'locked' || !s.paused) return stay(s);
      return go({...s, paused: false}, {type: 'resume'});
    case 'stop':
      if (s.phase !== 'locked') return stay(s);
      return go(
        {phase: 'stopping', chat: s.chat, elapsed: s.elapsed},
        {type: 'keep', chat: s.chat},
      );
    case 'send':
      if (s.phase === 'locked') return go(IDLE, {type: 'send', chat: s.chat});
      if (s.phase === 'preview') return go(IDLE, {type: 'sendDraft', draft: s.draft});
      return stay(s);
    case 'delete':
      if (s.phase === 'locked') return go(IDLE, {type: 'discard'});
      if (s.phase === 'preview') return go(IDLE, {type: 'deleteDraft', draft: s.draft});
      return stay(s);
    case 'stopped':
    case 'restore':
      if (s.phase !== 'idle' && s.phase !== 'stopping') return stay(s);
      if (s.phase === 'stopping' && s.chat !== e.draft.chat) return stay(s);
      return stay({phase: 'preview', chat: e.draft.chat, draft: e.draft});
    case 'short':
      if (s.phase === 'stopping') return stay(IDLE);
      if (s.phase === 'idle') return stay({phase: 'idle', hint: true});
      return stay(s);
    case 'hideHint':
      return s.phase === 'idle' && s.hint ? stay(IDLE) : stay(s);
    case 'leave':
      // Not sent: kept as the chat's draft (too short ones are thrown away when stopped).
      if (s.phase === 'starting') return go(IDLE, {type: 'discard'});
      if (s.phase === 'holding' || s.phase === 'locked')
        return go(IDLE, {type: 'keep', chat: s.chat});
      // Stopping: its draft is kept when the file is ready. Preview: it is already kept, and
      // still shows on coming back.
      return s.phase === 'idle' && s.hint ? stay(IDLE) : stay(s);
    case 'chat':
      // The composer now shows another chat: what was recorded stays with its own chat.
      if (s.phase === 'starting') return go(IDLE, {type: 'discard'});
      if (s.phase === 'holding' || s.phase === 'locked')
        return go(IDLE, {type: 'keep', chat: s.chat});
      if ((s.phase === 'stopping' || s.phase === 'preview') && s.chat !== e.chat)
        return stay(IDLE);
      return stay(s);
  }
}

// ---------- drafts ----------
// One per chat, in memory: a recording stopped (or interrupted by leaving) and not yet sent
// or deleted.
const drafts = new Map<string, Draft>();
export function saveDraft(draft: Draft) {
  drafts.set(draft.chat, draft);
}
export function draftFor(chat: string) {
  return drafts.get(chat) || null;
}
// Forget a chat's draft (sent or deleted). Only that very draft, when one is given: a newer
// one for the chat stays.
export function dropDraft(chat: string, draft?: Draft) {
  if (!draft || drafts.get(chat) === draft) drafts.delete(chat);
}
export function clearDrafts() {
  const all = [...drafts.values()];
  drafts.clear();
  return all;
}

// ---------- the waveform ----------
// A recording's levels (one reading every ~100 ms) squeezed or stretched to `count` bars.
export function squeeze(history: number[], count: number) {
  if (!history.length) return Array(count).fill(0.08) as number[];
  return Array.from({length: count}, (_, i) => {
    const from = Math.floor((i * history.length) / count);
    const to = Math.max(from + 1, Math.floor(((i + 1) * history.length) / count));
    let peak = 0;
    for (let j = from; j < to && j < history.length; j++)
      peak = Math.max(peak, history[j]);
    return peak;
  });
}

// The file's name, as before: voice-2026-12-05-10-30-00.m4a
export function voiceName(at = new Date()) {
  return `voice-${at.toISOString().slice(0, 19).replace(/[:T]/g, '-')}.m4a`;
}
