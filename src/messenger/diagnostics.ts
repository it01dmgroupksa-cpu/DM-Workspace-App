import AsyncStorage from '@react-native-async-storage/async-storage';
import {AppState, Platform} from 'react-native';
import {errorDevice, errorReportUrl} from './errorLog';
import {UPDATE_NUMBER} from './release';
import type {CallSummary} from './callStats';

// What the app tells the panel about itself, besides its errors (errorLog.ts) and call steps (callTrail.ts), for
// the panel's Person diagnostics page:
// - how long the app took to start: from the JavaScript bundle starting (startupMark.ts) to the first screen, and
//   to the chats list when the app opened on it;
// - how each call's connection held up (callStats.ts), sent when the call ends.
// Sent to the same signed link as the error log, one path over (/diagnostics), in small batches; kept on the phone
// until sent, so an app closed right after a call still reports it next time. A panel without the endpoint (404)
// is older: what waits is dropped and nothing more is sent until the app restarts.

export type Startup = {at: string; readyMs: number | null; chatsMs: number | null; chats: number | null};
type Queue = {startups: Startup[]; calls: CallSummary[]};
type Deps = {
  url(): string | null;
  device(): Promise<string>;
  post(url: string, body: string): Promise<{ok: boolean; status: number}>;
  load(): Promise<string | null>;
  save(value: string): Promise<void>;
  schedule(run: () => void, ms: number): void;
  about(): {platform: string; version: string; update: string; updateNumber: number | null};
};

const MAX_STARTUPS = 10;
const MAX_CALLS = 20;
const BATCH = 10;
const FLUSH_MS = 5_000;

// The panel takes the same link as the error report, one path over.
export const diagnosticsUrl = (report: string | null) =>
  report && report.includes('/app-errors?') ? report.replace('/app-errors?', '/diagnostics?') : null;

export function createDiagnostics(d: Deps) {
  let queue: Queue = {startups: [], calls: []};
  let loaded: Promise<void> | null = null;
  let pending = false;
  let sending: Promise<void> | null = null;
  let unsupported = false;
  const load = () =>
    (loaded ??= d
      .load()
      .then(saved => {
        const before = saved ? (JSON.parse(saved) as Partial<Queue>) : {};
        queue = {
          startups: [...(before.startups || []), ...queue.startups].slice(-MAX_STARTUPS),
          calls: [...(before.calls || []), ...queue.calls].slice(-MAX_CALLS),
        };
      })
      .catch(() => {}));
  const persist = () => d.save(JSON.stringify(queue)).catch(() => {});
  const soon = () => {
    if (pending || unsupported) return;
    pending = true;
    d.schedule(() => {
      pending = false;
      void api.flush();
    }, FLUSH_MS);
  };

  async function send() {
    await load();
    if (unsupported || (!queue.startups.length && !queue.calls.length)) return;
    try {
      // First: it waits for the error log to load its saved link (see problemReport.ts).
      const device = await d.device();
      const url = diagnosticsUrl(d.url());
      if (!url) return;
      const startups = queue.startups.slice(0, BATCH);
      const calls = queue.calls.slice(0, BATCH);
      const res = await d.post(url, JSON.stringify({device, ...d.about(), startups, calls}));
      if (res.status === 404) {
        // An older panel: nothing to send to.
        unsupported = true;
        queue = {startups: [], calls: []};
        await persist();
        return;
      }
      // Sent, or refused for good (a bad link waits for the next bootstrap's).
      if (res.ok || res.status === 400 || res.status === 413) {
        queue = {startups: queue.startups.slice(startups.length), calls: queue.calls.slice(calls.length)};
        await persist();
        if (queue.startups.length || queue.calls.length) soon();
      }
    } catch {
      /* offline: the next report or app start tries again */
    }
  }

  const add = <K extends keyof Queue>(kind: K, item: Queue[K][number], max: number) => {
    (queue[kind] as Queue[K][number][]).push(item);
    if (queue[kind].length > max) queue[kind] = queue[kind].slice(-max) as Queue[K];
    // Saved only once what was kept from before is in (see callTrail.ts).
    void load().then(persist);
    soon();
  };
  const api = {
    // Never throw, never wait.
    addStartup(s: Startup) {
      if (!unsupported) add('startups', s, MAX_STARTUPS);
    },
    addCall(c: CallSummary) {
      if (!unsupported) add('calls', c, MAX_CALLS);
    },
    flush(): Promise<void> {
      sending ??= send().finally(() => {
        sending = null;
      });
      return sending;
    },
    // For tests.
    queued: () => queue.startups.length + queue.calls.length,
  };
  return api;
}

function about() {
  let version = '';
  let update = '';
  try {
    version = require('expo-application').nativeApplicationVersion || '';
  } catch {}
  try {
    update = require('expo-updates').updateId || 'embedded';
  } catch {}
  return {platform: Platform.OS, version, update, updateNumber: UPDATE_NUMBER};
}

const KEY = 'durar.diagnostics.queue';
export const diagnostics = createDiagnostics({
  url: errorReportUrl,
  device: errorDevice,
  post: (url, body) => fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body}),
  load: () => AsyncStorage.getItem(KEY),
  save: value => AsyncStorage.setItem(KEY, value),
  schedule: (run, ms) => void setTimeout(run, ms),
  about,
});

// Sent when the app starts (once the error log knows its link), every minute while something waits, and when the
// app leaves the screen.
let started = false;
export function startDiagnostics() {
  if (started) return;
  started = true;
  try {
    setTimeout(() => void diagnostics.flush(), 10_000);
    setInterval(() => {
      if (diagnostics.queued()) void diagnostics.flush();
    }, 60_000);
    AppState.addEventListener('change', state => {
      if (state !== 'active' && diagnostics.queued()) void diagnostics.flush();
    });
  } catch {
    /* diagnostics are optional */
  }
}

// ---- start-up time ----
// The bundle's first moment (startupMark.ts, imported first by index.js), or this module's when it is missing.
const bundleStart = (): number => {
  const mark = (globalThis as any).__durarBundleStart;
  return typeof mark === 'number' ? mark : moduleStart;
};
const moduleStart = Date.now();
// A start measured longer than this was not a person waiting at the launcher (the app started in the background
// for a call or a notification and was opened later): not reported. AppState isn't asked: right at start it can
// still say "background" on a phone that is opening the app.
export const STARTUP_LIMIT_MS = 60_000;
// The chats list counts as the start's when it shows this soon after the first screen.
export const CHATS_WINDOW_MS = 15_000;

type StartupState = {readyMs: number | null; chatsMs: number | null; chats: number | null; done: boolean};
export function createStartupClock(
  report: (s: Startup) => void,
  deps: {start(): number; now(): number; schedule(run: () => void, ms: number): void},
) {
  const state: StartupState = {readyMs: null, chatsMs: null, chats: null, done: false};
  const finish = () => {
    if (state.done) return;
    state.done = true;
    if (state.readyMs == null || state.readyMs > STARTUP_LIMIT_MS) return;
    report({
      at: new Date(deps.start()).toISOString(),
      readyMs: state.readyMs,
      chatsMs: state.chatsMs,
      chats: state.chats,
    });
  };
  return {
    // The app's first screen is drawn (the navigation container is ready).
    firstScreen() {
      if (state.done || state.readyMs != null) return;
      state.readyMs = Math.max(0, deps.now() - deps.start());
      deps.schedule(finish, CHATS_WINDOW_MS);
    },
    // The chats list showed (from the phone's saved copy or the panel's), with this many chats.
    chatsList(chats: number) {
      if (state.done || state.chatsMs != null) return;
      const ms = Math.max(0, deps.now() - deps.start());
      if (state.readyMs == null) state.readyMs = ms; // the chats list was the first screen
      if (ms - state.readyMs <= CHATS_WINDOW_MS) {
        state.chatsMs = ms;
        state.chats = chats;
      }
      finish();
    },
  };
}

const startupClock = createStartupClock(s => diagnostics.addStartup(s), {
  start: bundleStart,
  now: Date.now,
  schedule: (run, ms) => void setTimeout(run, ms),
});
export const markFirstScreen = () => {
  try {
    startupClock.firstScreen();
  } catch {}
};
export const markChatsList = (chats: number) => {
  try {
    startupClock.chatsList(chats);
  } catch {}
};
