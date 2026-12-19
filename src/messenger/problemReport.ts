import {Platform} from 'react-native';
import {errorDevice, errorReportUrl, recentErrors} from './errorLog';
import {UPDATE_NUMBER} from './release';

// "Report a problem" (ReportProblemScreen): what the person wrote, an optional screenshot they picked, and what
// the app knows about itself (permissions, network, push registration, recent errors and call steps), sent to
// the panel with the error log's signed link, one path over (/problem-reports). The panel keeps it on the
// person's diagnostics page and tells IT in the Approval alerts group.

export type DiagnosticValue = string | number | boolean | null | string[];
export type Diagnostics = Record<string, DiagnosticValue>;
export type Screenshot = {base64: string; mime: string};
// sent; offline: no answer (try again); unsupported: the panel is older (404); busy: too many reports today;
// signedOut: no reporting link yet (Messenger hasn't started); refused: the panel said no for another reason.
export type ReportResult = 'sent' | 'offline' | 'unsupported' | 'busy' | 'signedOut' | 'refused' | 'tooLarge';

export const TEXT_MAX = 2000;
// The panel takes pictures up to 6 MB (decoded); base64 is a third larger.
export const SCREENSHOT_MAX_CHARS = Math.floor((6 * 1024 * 1024 * 4) / 3);

export const problemReportUrl = (report: string | null) =>
  report && report.includes('/app-errors?') ? report.replace('/app-errors?', '/problem-reports?') : null;

// Values the panel accepts: short strings, numbers, booleans, lists of short strings; at most 60 of them.
export function cleanDiagnostics(input: Record<string, unknown>): Diagnostics {
  const out: Diagnostics = {};
  for (const [key, value] of Object.entries(input).slice(0, 60)) {
    const k = key.slice(0, 60);
    if (value == null) out[k] = null;
    else if (typeof value === 'number') out[k] = Number.isFinite(value) ? value : null;
    else if (typeof value === 'boolean') out[k] = value;
    else if (Array.isArray(value)) out[k] = value.slice(-40).map(v => String(v).slice(0, 500));
    else if (typeof value === 'object') out[k] = JSON.stringify(value).slice(0, 4000);
    else out[k] = String(value).slice(0, 4000);
  }
  return out;
}

type SendDeps = {
  url(): string | null;
  device(): Promise<string>;
  post(url: string, body: string): Promise<{ok: boolean; status: number}>;
  about(): {platform: string; version: string; update: string; updateNumber: number | null};
};

export async function sendProblemReport(
  input: {text: string; screenshot?: Screenshot | null; diagnostics: Diagnostics},
  d: SendDeps = defaultDeps,
): Promise<ReportResult> {
  const text = input.text.trim().slice(0, TEXT_MAX);
  if (input.screenshot && input.screenshot.base64.length > SCREENSHOT_MAX_CHARS) return 'tooLarge';
  try {
    // First: it waits for the error log to load its saved link (right after the app starts, before Messenger has
    // started, the link is only known once that is done).
    const device = await d.device();
    const url = problemReportUrl(d.url());
    if (!url) return 'signedOut';
    const res = await d.post(
      url,
      JSON.stringify({
        device,
        ...d.about(),
        text,
        ...(input.screenshot ? {screenshot: input.screenshot} : {}),
        diagnostics: input.diagnostics,
      }),
    );
    if (res.ok) return 'sent';
    if (res.status === 404) return 'unsupported';
    if (res.status === 429) return 'busy';
    if (res.status === 413) return 'tooLarge';
    if (res.status === 401) return 'signedOut';
    return res.status >= 500 ? 'offline' : 'refused';
  } catch {
    return 'offline';
  }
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
const defaultDeps: SendDeps = {
  url: errorReportUrl,
  device: errorDevice,
  post: (url, body) => fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body}),
  about,
};

// A step that takes too long (a native module that never answers) gives up rather than hold the report.
function within<T>(work: Promise<T>, ms = 3000): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work.catch(() => null),
    new Promise<null>(resolve => {
      timer = setTimeout(() => resolve(null), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

// What the app knows about itself right now. Every part is optional: one that fails is left out.
export async function collectDiagnostics(extra: Record<string, unknown> = {}): Promise<Diagnostics> {
  const info: Record<string, unknown> = {
    os: `${Platform.OS} ${String(Platform.Version ?? '')}`.trim(),
    updateNumber: UPDATE_NUMBER,
    recentErrors: recentErrors(),
    ...extra,
  };
  // Each require stays a literal inside the arrow: Metro bundles only requires it can read at build time, and
  // refuses require(variable) ("Invalid call"), which stopped the Android update #2 export on 2026-12-19.
  const tryRequire = (load: () => any) => {
    try {
      return load();
    } catch {
      return null;
    }
  };
  const application = tryRequire(() => require('expo-application'));
  if (application) info.app = `${application.nativeApplicationVersion ?? ''} (${application.nativeBuildVersion ?? ''})`;
  const updates = tryRequire(() => require('expo-updates'));
  if (updates) {
    info.updateId = updates.updateId ?? 'embedded';
    info.runtime = updates.runtimeVersion ?? null;
    info.channel = updates.channel ?? null;
  }
  const device = tryRequire(() => require('expo-device'));
  if (device) info.model = [device.manufacturer, device.modelName].filter(Boolean).join(' ') || null;
  const [notifications, network, calls, steps] = await Promise.all([
    within(
      (async () => {
        const n = tryRequire(() => require('expo-notifications'));
        return n ? await n.getPermissionsAsync() : null;
      })(),
    ),
    within(
      (async () => {
        const net = tryRequire(() => require('@react-native-community/netinfo'));
        return net ? await (net.default ?? net).fetch() : null;
      })(),
    ),
    within(
      (async () => {
        const {nativeCalls} = require('./nativeCalls');
        return await nativeCalls.diagnostics();
      })(),
    ),
    within(
      (async () => {
        const {nativeCalls} = require('./nativeCalls');
        return await nativeCalls.callEvents();
      })(),
    ),
  ]);
  if (notifications) info.notifications = (notifications as any).status ?? String((notifications as any).granted);
  if (network) {
    const net = network as any;
    info.network = `${net.type ?? 'unknown'}${net.isConnected === false ? ' (not connected)' : ''}${
      net.isInternetReachable === false ? ' (no internet)' : ''
    }`;
  }
  if (calls) info.callCheck = calls;
  if (typeof steps === 'string' && steps) info.callSteps = steps.split('\n').filter(Boolean).slice(-25);
  try {
    const {thisDevice} = require('./device');
    info.pushRegistered = ['expo', 'fcm', 'voip'].filter(k => thisDevice.has(k)).join(', ') || 'none';
  } catch {}
  return cleanDiagnostics(info);
}
