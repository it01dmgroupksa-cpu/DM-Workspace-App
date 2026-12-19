import {Platform} from 'react-native';
import {requireOptionalNativeModule} from 'expo';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {logError, type ErrorKind} from './errorLog';

// The app's own native health checks (modules/dm-diagnostics), in builds from the next APK and
// iOS build, reported through the app error log (errorLog.ts) to the panel, no third-party
// service:
// - Android 11+: why the app's last runs ended (ActivityManager's exit reasons): a crash (with the
//   Java stack), "isn't responding" (with the main thread's trace), killed for memory while in use;
// - iPhone: MetricKit's crash and hang reports, kept natively until sent;
// - Android: this app's battery optimisation, and its exact settings screen (the call check).
// Builds without the module (every APK up to 1.4, the iPhones' current build): all of it quietly
// does nothing, and the battery check keeps using DmCalls (nativeCalls.ts).

export type ExitInfo = {
  reason: string;
  timestamp: number;
  description?: string | null;
  importance?: number | null;
  status?: number | null;
  pss?: number | null; // KB
  rss?: number | null; // KB
  process?: string | null;
  summary?: string | null; // setStateSummary of that run
  crashType?: string | null;
  crashMessage?: string | null;
  trace?: string | null;
  subject?: string | null; // "isn't responding": what Android was waiting for (the trace's Subject)
};
export type IosDiagnostic = {
  id: string;
  type: string; // crash | hang
  at: number;
  appVersion?: string;
  build?: string;
  os?: string;
  device?: string;
  exceptionType?: number;
  exceptionCode?: number;
  signal?: number;
  terminationReason?: string;
  vmRegion?: string;
  objcException?: string;
  hangMs?: number;
  stack?: string;
  lastRun?: string;
};
export type BatteryStatus = {
  ignoring: boolean; // Unrestricted: not optimised
  restricted: boolean; // Restricted: no background work at all (Android 9+)
  powerSave: boolean; // Battery Saver is on
  canAsk: boolean; // this build may show Android's own question (not the Google Play build)
};
type Native = {
  previousExits?(since: number, max: number): Promise<ExitInfo[]>;
  setStateSummary?(text: string): void;
  takeDiagnostics?(): Promise<IosDiagnostic[]>;
  dropDiagnostics?(ids: string[]): void;
  isIgnoringBatteryOptimizations?(): boolean;
  batteryStatus?(): BatteryStatus;
  openBatteryOptimizationSettings?(): string;
  addListener?(event: string, listener: (body: unknown) => void): {remove(): void};
};

let cached: Native | null | undefined;
function native(): Native | null {
  if (cached === undefined) {
    try {
      cached = Platform.OS === 'web' ? null : requireOptionalNativeModule<Native>('DmDiagnostics');
    } catch {
      cached = null;
    }
  }
  return cached ?? null;
}
// Tests: forget the module looked up.
export function resetDeviceHealthForTests() {
  cached = undefined;
  started = false;
  summarized = false;
}

// ---------- why the last run ended ----------

const SEEN_KEY = 'durar.exitReasons.seen'; // the newest exit time handled (ms)
const FIRST_LOOK_MS = 24 * 3600_000; // the first start on a new build looks back a day
const MAX_EXITS = 16;
// ActivityManager.RunningAppProcessInfo importance: up to "perceptible" the person was using the
// app, or it was doing something they would notice (a call's foreground service is 125).
const IN_USE = 230;

type Report = {kind: ErrorKind; fatal: boolean; message: string; stack: string; context: Record<string, unknown>};

// Android's own words for how a run ended that say no more than the reason itself.
const GENERIC = /^(crash|native crash|anr|bg anr|user request after error|unknown)$/i;
// The cause, short and without the parts that change every time (the panel groups alerts by it):
// the first of the texts that says something.
export function shortCause(...texts: (string | null | undefined)[]) {
  for (const text of texts) {
    const first = String(text || '')
      .split('\n')[0]
      .replace(/^\s*(user request after error|bg anr|anr)\s*:\s*/i, '');
    const cut = first.search(/[(:{]/);
    const cause = (cut > 0 ? first.slice(0, cut) : first).trim().slice(0, 80);
    if (cause && !GENERIC.test(cause)) return cause;
  }
  return '';
}
const mb = (kb?: number | null) => (typeof kb === 'number' && kb > 0 ? Math.round(kb / 1024) : null);

// What an Android exit is worth reporting as; null for a normal end (closed by the person, an app
// update, killed in the background to free memory, …).
export function exitReport(e: ExitInfo): Report | null {
  const inUse = typeof e.importance === 'number' && e.importance > 0 && e.importance <= IN_USE;
  const context = {
    exit: e.reason,
    importance: e.importance ?? null,
    pssMB: mb(e.pss),
    rssMB: mb(e.rss),
    process: e.process ?? null,
    lastRun: e.summary ?? null,
    description: e.description ? String(e.description).slice(0, 300) : null,
    ...(e.subject ? {subject: String(e.subject).slice(0, 300)} : {}),
  };
  const colon = (cause: string) => (cause ? `: ${cause}` : '');
  switch (e.reason) {
    case 'crash': {
      // A JavaScript error that ended the app was reported by itself (telemetry.ts).
      if (/JavascriptException/.test(e.crashType || '')) return null;
      const what = e.crashType
        ? `${e.crashType.split('.').pop()}${e.crashMessage ? ` ${shortCause(e.crashMessage)}` : ''}`
        : shortCause(e.description);
      return {kind: 'crash', fatal: true, message: `Android: the app crashed${colon(what)}`, stack: e.trace || '', context};
    }
    case 'crash-native':
      return {kind: 'crash', fatal: true, message: `Android: the app crashed in native code${colon(shortCause(e.description))}`, stack: e.trace || '', context};
    case 'anr':
      return {kind: 'crash', fatal: true, message: `Android: the app stopped responding (ANR)${colon(shortCause(e.subject, e.description))}`, stack: e.trace || '', context};
    case 'init-failure':
      return {kind: 'crash', fatal: true, message: `Android: the app failed to start${colon(shortCause(e.description))}`, stack: '', context};
    case 'excessive-resource-usage':
      return {kind: 'other', fatal: false, message: 'Android: the app was stopped for using too much battery or processor', stack: '', context};
    case 'low-memory':
      return inUse
        ? {kind: 'other', fatal: false, message: 'Android: the app was closed for low memory while in use', stack: '', context}
        : null;
    case 'signaled':
      return inUse
        ? {kind: 'other', fatal: false, message: `Android: the app was killed while in use (signal ${e.status ?? '?'})`, stack: '', context}
        : null;
    default:
      return null;
  }
}

const SIGNALS: Record<number, string> = {4: 'SIGILL', 5: 'SIGTRAP', 6: 'SIGABRT', 8: 'SIGFPE', 9: 'SIGKILL', 10: 'SIGBUS', 11: 'SIGSEGV'};
const HANG_MS = 2000; // shorter hangs are not reported

// What an iPhone MetricKit report is worth reporting as; null for a short hang.
export function iosReport(d: IosDiagnostic): Report | null {
  const context = {
    report: d.type,
    appVersion: d.appVersion ?? null,
    build: d.build ?? null,
    os: d.os ?? null,
    device: d.device ?? null,
    lastRun: d.lastRun ?? null,
    exceptionType: d.exceptionType ?? null,
    exceptionCode: d.exceptionCode ?? null,
    signal: d.signal ?? null,
    terminationReason: d.terminationReason ? d.terminationReason.slice(0, 300) : null,
  };
  if (d.type === 'crash') {
    // A JavaScript error that ended the app (React Native's RCTFatal, named from iOS 17) was
    // reported by itself (errorLog.ts).
    if (/^RCTFatalException\b/.test(d.objcException || '')) return null;
    const cause = d.objcException
      ? shortCause(d.objcException.replace(/:\s*/, ' '))
      : d.terminationReason
      ? shortCause(d.terminationReason)
      : typeof d.signal === 'number'
      ? SIGNALS[d.signal] || `signal ${d.signal}`
      : '';
    return {kind: 'crash', fatal: true, message: `iPhone: the app crashed${cause ? `: ${cause}` : ''}`, stack: d.stack || '', context};
  }
  if (d.type === 'hang') {
    if (typeof d.hangMs !== 'number' || d.hangMs < HANG_MS) return null;
    return {kind: 'other', fatal: false, message: `iPhone: the app froze for ${Math.round(d.hangMs / 1000)} s`, stack: d.stack || '', context};
  }
  return null;
}

const asError = (r: Report) => ({message: r.message, stack: r.stack});

// Android: the runs that ended since the last look, each worth it reported once.
export async function reportPreviousExits(now = Date.now()) {
  const m = native();
  if (Platform.OS !== 'android' || typeof m?.previousExits !== 'function') return 0;
  let seen = 0;
  try {
    seen = Number(await AsyncStorage.getItem(SEEN_KEY)) || 0;
  } catch {
    /* read as never */
  }
  const since = seen > 0 ? seen : now - FIRST_LOOK_MS;
  let exits: ExitInfo[] = [];
  try {
    exits = (await m.previousExits(since, MAX_EXITS)) || [];
  } catch {
    return 0;
  }
  let reported = 0;
  let newest = seen;
  for (const e of [...exits].sort((a, b) => a.timestamp - b.timestamp)) {
    if (!(e?.timestamp > since)) continue;
    newest = Math.max(newest, e.timestamp);
    const r = exitReport(e);
    if (!r) continue;
    logError(r.kind, asError(r), r.context, r.fatal, e.timestamp);
    reported++;
  }
  if (newest > seen) await AsyncStorage.setItem(SEEN_KEY, String(newest)).catch(() => {});
  return reported;
}

// iPhone: MetricKit's reports kept since the last look; each goes once it is in the error log.
export async function reportIosDiagnostics() {
  const m = native();
  if (Platform.OS !== 'ios' || typeof m?.takeDiagnostics !== 'function') return 0;
  let list: IosDiagnostic[] = [];
  try {
    list = (await m.takeDiagnostics()) || [];
  } catch {
    return 0;
  }
  let reported = 0;
  const done: string[] = [];
  for (const d of list) {
    if (!d?.id) continue;
    done.push(d.id);
    const r = iosReport(d);
    if (!r) continue;
    logError(r.kind, asError(r), r.context, r.fatal, d.at);
    reported++;
  }
  if (done.length)
    try {
      m.dropDiagnostics?.(done);
    } catch {
      /* sent again next time: the panel keeps both */
    }
  return reported;
}

let summarized = false;
// What this run is, handed back with its exit (Android) or with MetricKit's reports (iPhone): the
// app update it runs. Once a run (that doesn't change until the next start).
export function setRunSummary() {
  const m = native();
  if (summarized || typeof m?.setStateSummary !== 'function') return;
  summarized = true;
  let update = 'embedded';
  let version = '';
  try {
    update = String(require('expo-updates').updateId || 'embedded').slice(0, 8);
  } catch {}
  try {
    version = require('expo-application').nativeApplicationVersion || '';
  } catch {}
  try {
    m.setStateSummary(`update ${update} app ${version}`.trim());
  } catch {}
}

let started = false;
// Once per app start (messenger/index.tsx), a little after it, off the start's busy moment. The
// run's summary is usually set already (index.tsx sets it at once, so a crash in the first seconds
// has it too).
export function startDeviceHealth() {
  if (started || !native()) return;
  started = true;
  setRunSummary();
  reportPreviousExits().catch(() => {});
  reportIosDiagnostics().catch(() => {});
  // iPhone: a report that arrives while the app runs.
  try {
    native()?.addListener?.('DmDiagnosticsReceived', () => {
      reportIosDiagnostics().catch(() => {});
    });
  } catch {}
}

// ---------- battery ----------

// Android with the module: this app's battery optimisation. null elsewhere (iPhone, older builds).
export function batteryStatus(): BatteryStatus | null {
  const m = native();
  if (Platform.OS !== 'android' || typeof m?.batteryStatus !== 'function') return null;
  try {
    const s = m.batteryStatus();
    return {
      ignoring: s?.ignoring !== false,
      restricted: s?.restricted === true,
      powerSave: s?.powerSave === true,
      canAsk: s?.canAsk === true,
    };
  } catch {
    return null;
  }
}
// Free to run in the background: not optimised and not restricted.
export const batteryOk = (s: BatteryStatus) => s.ignoring && !s.restricted;
// Android with the module: is this app left out of battery optimisation (Unrestricted)? null
// elsewhere (iPhone, older builds: nativeCalls.batteryExempt asks DmCalls instead).
export function isIgnoringBatteryOptimizations(): boolean | null {
  const m = native();
  if (Platform.OS !== 'android' || typeof m?.isIgnoringBatteryOptimizations !== 'function') return null;
  try {
    return m.isIgnoringBatteryOptimizations() !== false;
  } catch {
    return null;
  }
}

// Opens this app's exact battery screen; which one opened ('request', 'app', 'list', 'none'), or
// null when the build has no module or it failed (the caller uses DmCalls instead).
export function openBatterySettings(): string | null {
  const m = native();
  if (Platform.OS !== 'android' || typeof m?.openBatteryOptimizationSettings !== 'function') return null;
  try {
    return m.openBatteryOptimizationSettings() || 'none';
  } catch {
    return null;
  }
}
