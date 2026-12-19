import AsyncStorage from '@react-native-async-storage/async-storage';
import {AppState, Platform} from 'react-native';
import {UPDATE_NUMBER} from './release';

// The app's own error log, sent straight to the panel (not through ERP, so it still arrives when ERP
// is the problem) with the signed link Messenger's bootstrap gives (errorReport). The panel keeps
// each report 30 days and tells the "Approval alerts" group about each new kind of error.
// Errors wait on the phone (AsyncStorage) until they are sent, so a crash is reported on the next
// start. Reporting must never make anything worse: every step here swallows its own failures.

export type ErrorKind = 'crash' | 'error' | 'promise' | 'render' | 'erp' | 'panel' | 'pdf' | 'approval' | 'push' | 'call' | 'upload' | 'other';
type Event = {
  at: string;
  kind: ErrorKind;
  message: string;
  stack: string;
  fatal: boolean;
  context: Record<string, string | number | boolean | null>;
};

const QUEUE_KEY = 'durar.errorLog.queue';
const URL_KEY = 'durar.errorLog.url';
const DEVICE_KEY = 'durar.errorLog.device';
const MAX_QUEUE = 60;
const SAME_WINDOW_MS = 60_000; // the same error again within a minute is not sent again
const FLUSH_MS = 20_000;

let queue: Event[] = [];
let url: string | null = null;
let device = '';
let loaded: Promise<void> | null = null;
const recent = new Map<string, number>();
// The last few errors of this run, for Report a problem (ReportProblemScreen): kind and first line only.
const lastErrors: string[] = [];
export const recentErrors = () => lastErrors.slice();

function about() {
  let version = '';
  let update = '';
  try {
    version = require('expo-application').nativeApplicationVersion || '';
  } catch {}
  try {
    update = require('expo-updates').updateId || 'embedded';
  } catch {}
  return {platform: Platform.OS, version, update, ...(UPDATE_NUMBER != null ? {updateNumber: UPDATE_NUMBER} : {})};
}

function load() {
  if (!loaded)
    loaded = (async () => {
      try {
        const [q, u, d] = await Promise.all([AsyncStorage.getItem(QUEUE_KEY), AsyncStorage.getItem(URL_KEY), AsyncStorage.getItem(DEVICE_KEY)]);
        const saved = q ? (JSON.parse(q) as Event[]) : [];
        // Errors logged before this load were saved too: keep each once.
        const id = (e: Event) => `${e.at}\n${e.kind}\n${e.message}`;
        const have = new Set(queue.map(id));
        queue = [...saved.filter(e => !have.has(id(e))), ...queue].slice(-MAX_QUEUE);
        url = url || u;
        device = d || Math.random().toString(16).slice(2, 10) + Date.now().toString(16).slice(-6);
        if (!d) await AsyncStorage.setItem(DEVICE_KEY, device);
      } catch {}
    })();
  return loaded;
}
const save = () => AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(queue)).catch(() => {});

// The signed link and this phone's id, for the call log (callTrail.ts), which reports to the same
// person's link on the panel.
export const errorReportUrl = () => url;
export const errorDevice = async () => {
  await load();
  return device;
};

// Where to send: the signed link from Messenger's bootstrap (null after signing out: the queue is dropped).
export function setErrorReportUrl(next: string | null | undefined) {
  url = next || null;
  if (url) {
    AsyncStorage.setItem(URL_KEY, url).catch(() => {});
    flushErrors();
  } else {
    queue = [];
    AsyncStorage.multiRemove([URL_KEY, QUEUE_KEY]).catch(() => {});
  }
}

const clean = (context: Record<string, unknown> = {}) => {
  const out: Event['context'] = {};
  for (const [k, v] of Object.entries(context).slice(0, 12)) {
    if (v == null) out[k] = null;
    else if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else out[k] = String(v).slice(0, 300);
  }
  return out;
};

// Log one error. context: what the person was doing (doctype, name, method, screen, status...).
// at: when it happened (ms), for one found later (a crash reported at the next start); now otherwise.
export function logError(kind: ErrorKind, error: unknown, context?: Record<string, unknown>, fatal = false, at?: number) {
  try {
    const e = error as any;
    const message = String(e?.message ?? e ?? 'Unknown error').slice(0, 1000);
    const key = `${kind}\n${message}`;
    const now = Date.now();
    if (!fatal && now - (recent.get(key) ?? 0) < SAME_WINDOW_MS) return;
    recent.set(key, now);
    if (recent.size > 200) recent.clear();
    const when = typeof at === 'number' && Number.isFinite(at) && at > 0 ? at : now;
    queue.push({at: new Date(when).toISOString(), kind, message, stack: String(e?.stack ?? '').slice(0, 4000), fatal, context: clean(context)});
    lastErrors.push(`${new Date(when).toISOString().slice(11, 19)} ${kind}: ${message.split('\n')[0].slice(0, 200)}`);
    if (lastErrors.length > 15) lastErrors.shift();
    if (queue.length > MAX_QUEUE) queue = queue.slice(-MAX_QUEUE);
    save();
    if (fatal) flushErrors();
  } catch {}
}

// One send at a time; asking again while one runs waits for that one.
let inflight: Promise<void> | null = null;
export function flushErrors(): Promise<void> {
  if (!inflight)
    inflight = send().finally(() => {
      inflight = null;
    });
  return inflight;
}
async function send() {
  try {
    await load();
    if (!url || !queue.length) return;
    const batch = queue.slice(0, 30);
    const res = await fetch(url, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({device, ...about(), events: batch}),
    });
    // Sent (or refused for good: a bad or expired link waits for the next bootstrap's new one).
    if (res.ok || res.status === 400 || res.status === 413) {
      queue = queue.slice(batch.length);
      await save();
    }
  } catch {
    /* offline: try again later */
  }
}

let started = false;
export function startErrorLog() {
  if (started) return;
  started = true;
  load().then(() => flushErrors());
  setInterval(() => flushErrors(), FLUSH_MS);
  AppState.addEventListener('change', s => {
    if (s !== 'active') flushErrors();
  });
  // Promises that fail with nothing catching them (Hermes).
  try {
    (global as any).HermesInternal?.enablePromiseRejectionTracker?.({
      allRejections: true,
      onUnhandled: (_id: number, error: unknown) => logError('promise', error),
    });
  } catch {}
}
