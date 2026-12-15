import AsyncStorage from '@react-native-async-storage/async-storage';
import {Platform} from 'react-native';
import {errorDevice, errorReportUrl} from './errorLog';

// This phone's side of each call, sent to the panel and kept next to the server's own trail
// (messenger_call_events, the monitor's Calls view): when the call screen joined, LiveKit
// connected or dropped and why, who or what hung up (the button, the notification, a
// headset, the server), the connection quality, and the person's rating. Without it a call
// that dropped on someone's phone could not be explained (Arshad, 2026-12-15: the phone's
// own log was lost when the app was reinstalled).
//
// It goes to the same signed link as the error log (errorLog.ts), at /call-trail, and is
// kept on the phone until sent, so a call that ends with the app being killed still reports.

export type TrailEvent = {callId: string; event: string; detail?: string; at: string};

type Deps = {
  url(): string | null;
  device(): Promise<string>;
  post(url: string, body: string): Promise<{ok: boolean; status: number}>;
  load(): Promise<string | null>;
  save(value: string): Promise<void>;
  now(): number;
  schedule(run: () => void, ms: number): void;
};

const MAX = 120;
const FLUSH_MS = 4_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The panel takes the same link as the error report, one path over.
export const trailUrl = (report: string | null) =>
  report && report.includes('/app-errors?') ? report.replace('/app-errors?', '/call-trail?') : null;

export function createCallTrail(d: Deps) {
  let queue: TrailEvent[] = [];
  let loaded: Promise<void> | null = null;
  let pending = false;
  let sending: Promise<void> | null = null;
  const load = () =>
    (loaded ??= d
      .load()
      .then(saved => {
        const before = saved ? (JSON.parse(saved) as TrailEvent[]) : [];
        queue = [...before, ...queue].slice(-MAX);
      })
      .catch(() => {}));
  const persist = () => d.save(JSON.stringify(queue)).catch(() => {});

  async function send() {
    await load();
    const url = trailUrl(d.url());
    if (!url || !queue.length) return;
    const batch = queue.slice(0, 40);
    try {
      const device = await d.device();
      const res = await d.post(
        url,
        JSON.stringify({device, platform: Platform.OS, events: batch}),
      );
      // Sent, or refused for good (a bad link waits for the next bootstrap's).
      if (res.ok || res.status === 400 || res.status === 413) {
        queue = queue.slice(batch.length);
        await persist();
      }
    } catch {
      /* offline: the next call step or app start tries again */
    }
  }

  const api = {
    // One step of one call. Never throws, never waits.
    add(callId: string | null | undefined, event: string, detail?: string) {
      if (!callId || !UUID.test(callId)) return;
      queue.push({
        callId,
        event: event.slice(0, 40),
        ...(detail ? {detail: detail.slice(0, 300)} : {}),
        at: new Date(d.now()).toISOString(),
      });
      if (queue.length > MAX) queue = queue.slice(-MAX);
      // Saved only once the steps kept from before are in: saving first would store this
      // step, then load it back as an old one and send it twice.
      void load().then(persist);
      if (pending) return;
      pending = true;
      d.schedule(() => {
        pending = false;
        void api.flush();
      }, FLUSH_MS);
    },
    flush(): Promise<void> {
      sending ??= send().finally(() => {
        sending = null;
      });
      return sending;
    },
    // For tests.
    queued: () => queue.length,
  };
  return api;
}

const KEY = 'dm.call.trail';
export const callTrail = createCallTrail({
  url: errorReportUrl,
  device: errorDevice,
  post: (url, body) =>
    fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body}),
  load: () => AsyncStorage.getItem(KEY),
  save: value => AsyncStorage.setItem(KEY, value),
  now: Date.now,
  schedule: (run, ms) => void setTimeout(run, ms),
});
export const trail = (
  callId: string | null | undefined,
  event: string,
  detail?: string,
) => callTrail.add(callId, event, detail);
