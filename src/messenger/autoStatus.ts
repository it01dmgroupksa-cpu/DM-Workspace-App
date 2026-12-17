import {AppState, Platform} from 'react-native';
import {requireOptionalNativeModule} from 'expo';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import {relay} from './api';
import {transient} from './outbox';
import {currentSession, loadSavedSession, onBeforeSignOut, sessionKnown, type Session} from './session';
import type {StaffStatus} from './staffStatus';

// Automatic status (panel lib/messenger/staff-status-auto.ts, 2026-12-17). Between the morning
// check-in and check-out (the panel says when, from ERP) the phone watches the office zones and the
// person's home pin, and reports each enter and exit with the time it really happened. The phone
// never decides a status: the panel waits out the dwell times, knows the lunch hours and picks the
// status. Events wait on the phone while it is offline and go when it can.
//
// expo-task-manager is a native module only in builds made after 2026-12-17. Older builds get this
// same JS, and importing the module there throws at load, so it is looked up first and required
// lazily. On such builds every export here quietly does nothing.

export type AutoZone = {
  id: string;
  kind: 'office' | 'home';
  name: string;
  lat: number;
  lng: number;
  radius: number;
};
export type AutoView =
  | {available: false}
  | {
      available: true;
      consentVersion: string;
      consented: boolean;
      tracking: boolean;
      since: string | null;
      zones: AutoZone[];
      dwell: {out: number; in: number};
    };

export const AUTO_ZONES_TASK = 'durar-status-zones';
export const AUTO_PUSH_TASK = 'durar-status-push';

// One raw event as the panel's status.geo takes it.
type GeoEvent = {
  clientId: string;
  zone: {kind: 'office' | 'home'; id: string};
  transition: 'enter' | 'exit';
  at: string;
  location?: {lat: number; lng: number; accuracy?: number};
};
type WithAuto = StaffStatus & {auto?: AutoView};

const QUEUE_KEY = 'messenger.autoStatus.queue';
const VIEW_KEY = 'messenger.autoStatus.view';
const ZONES_KEY = 'messenger.autoStatus.zones';
// Where the phone is today, zone by zone, to tell real crossings from the OS's start-up reports.
const PLACE_KEY = 'messenger.autoStatus.place';
// Whose events the queue holds after a sign-out that kept them (session expired, not "Sign out").
const OWNER_KEY = 'messenger.autoStatus.queueOwner';
const QUEUE_MAX = 500; // two working days of comings and goings, with room to spare
const BATCH = 100; // the panel's status.geo limit
const MAX_REGIONS = 20; // iOS watches at most 20 regions per app

type TaskManager = {
  defineTask: (name: string, fn: (body: {data?: any; error?: any}) => unknown) => void;
  isTaskDefined?: (name: string) => boolean;
  isTaskRegisteredAsync?: (name: string) => Promise<boolean>;
};
let taskManagerModule: TaskManager | null | undefined;
function taskManager(): TaskManager | null {
  if (taskManagerModule !== undefined) return taskManagerModule;
  taskManagerModule = null;
  try {
    if (Platform.OS !== 'web' && requireOptionalNativeModule('ExpoTaskManager')) {
      taskManagerModule = require('expo-task-manager') as TaskManager;
    }
  } catch {
    taskManagerModule = null;
  }
  return taskManagerModule;
}

// The build can watch zones in the background: expo-task-manager is in it and expo-location can geofence.
export function autoStatusSupported(): boolean {
  try {
    return !!taskManager() && typeof (Location as any).startGeofencingAsync === 'function';
  } catch {
    return false;
  }
}

// ---- The queue of events not yet accepted by the panel ----

const queueListeners = new Set<(size: number) => void>();
export function onAutoQueueChange(listener: (size: number) => void): () => void {
  queueListeners.add(listener);
  return () => {
    queueListeners.delete(listener);
  };
}

async function readQueue(): Promise<GeoEvent[]> {
  try {
    const raw = await AsyncStorage.getItem(QUEUE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

// Changes to the queue go one at a time: a zone event can land while a flush removes what it sent.
let queueChain: Promise<unknown> = Promise.resolve();
function changeQueue(change: (queue: GeoEvent[]) => GeoEvent[]): Promise<number> {
  const run = queueChain.then(async () => {
    const next = change(await readQueue());
    if (next.length) await AsyncStorage.setItem(QUEUE_KEY, JSON.stringify(next));
    else await AsyncStorage.removeItem(QUEUE_KEY);
    return next.length;
  });
  queueChain = run.catch(() => undefined);
  return run.then(size => {
    queueListeners.forEach(listener => {
      try {
        listener(size);
      } catch {
        // A screen's listener failing is not the queue's problem.
      }
    });
    return size;
  });
}

export async function autoQueueSize(): Promise<number> {
  return (await readQueue()).length;
}

const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
function clientId(): string {
  let id = Date.now().toString(36);
  for (let i = 0; i < 14; i++) id += ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)];
  return id;
}

// "office:12" -> {kind: 'office', id: '12'}; only the first ':' splits, so ids may hold their own.
export function parseZoneIdentifier(identifier: unknown): GeoEvent['zone'] | null {
  if (typeof identifier !== 'string') return null;
  const at = identifier.indexOf(':');
  if (at < 1) return null;
  const kind = identifier.slice(0, at);
  const id = identifier.slice(at + 1);
  if ((kind !== 'office' && kind !== 'home') || !id) return null;
  return {kind, id};
}

// Where the phone last knew it was; never a fresh fix (that costs battery and time in a task).
async function lastKnownLocation(): Promise<GeoEvent['location'] | undefined> {
  try {
    const fix = await Location.getLastKnownPositionAsync({maxAge: 10 * 60_000});
    const c = fix?.coords;
    if (!c || !Number.isFinite(c.latitude) || !Number.isFinite(c.longitude)) return undefined;
    return {
      lat: c.latitude,
      lng: c.longitude,
      ...(typeof c.accuracy === 'number' && Number.isFinite(c.accuracy) ? {accuracy: c.accuracy} : {}),
    };
  } catch {
    return undefined;
  }
}

// The Riyadh calendar day (UTC+3, no daylight saving) of a time: the panel's working day.
export const riyadhDay = (time: number | string | Date) =>
  new Date(new Date(time).getTime() + 3 * 3_600_000).toISOString().slice(0, 10);

// Tracking is for today's check-in only. A view whose check-in was another day (the check-out push
// never came) watches nothing, so nothing is reported after work or on a day off.
function trackingNow(view: AutoView | null | undefined, now = Date.now()): boolean {
  return (
    !!view?.available &&
    view.consented &&
    view.tracking &&
    !!view.since &&
    riyadhDay(view.since) === riyadhDay(now)
  );
}

// Each time zones are registered (check-in, every app start on iPhone, a wake-up) the OS reports
// the state of every zone: an exit for each one the phone is outside and an enter for the one it is
// in. Those are not crossings. The phone keeps, per day, where it is zone by zone and passes on only
// real changes. An exit from a zone it never saw entered goes only as the day's first report (it
// tells the panel the person checked in away from the office), never as 19 of them.
type Place = {day: string; sent: boolean; zones: Record<string, 'in' | 'out'>};
let placeChain: Promise<unknown> = Promise.resolve();
function isCrossing(zone: GeoEvent['zone'], transition: GeoEvent['transition'], now: number): Promise<boolean> {
  const run = placeChain.then(async () => {
    const today = riyadhDay(now);
    let place: Place | null = null;
    try {
      place = JSON.parse((await AsyncStorage.getItem(PLACE_KEY)) || 'null');
    } catch {
      place = null;
    }
    if (!place || place.day !== today || !place.zones) place = {day: today, sent: false, zones: {}};
    const key = `${zone.kind}:${zone.id}`;
    const was = place.zones[key];
    let send: boolean;
    if (transition === 'enter') {
      send = was !== 'in';
      // Offices and homes never overlap: entering one kind means leaving the other (as the panel reads it).
      if (send) for (const k of Object.keys(place.zones)) if (!k.startsWith(`${zone.kind}:`)) place.zones[k] = 'out';
      place.zones[key] = 'in';
    } else {
      send = was === 'in' || (was === undefined && !place.sent);
      place.zones[key] = 'out';
    }
    if (send) place.sent = true;
    await AsyncStorage.setItem(PLACE_KEY, JSON.stringify(place));
    return send;
  });
  placeChain = run.catch(() => undefined);
  // Can't tell (storage failed): pass it on, the panel ignores a repeat.
  return run.catch(() => true);
}

// The geofencing task: the OS hands over one enter or exit. Its time is now, when it arrives.
async function onZoneEvent(data: any, error: any): Promise<void> {
  try {
    if (error || !data) return;
    const now = Date.now();
    const at = new Date(now).toISOString();
    const transition =
      data.eventType === Location.GeofencingEventType.Enter
        ? 'enter'
        : data.eventType === Location.GeofencingEventType.Exit
        ? 'exit'
        : null;
    const zone = parseZoneIdentifier(data.region?.identifier);
    if (!transition || !zone) return;
    // Outside today's tracking (check-out push lost, a new day): stop watching, report nothing.
    const view = await readView();
    if (!trackingNow(view, now)) {
      await apply(view, false);
      return;
    }
    if (!(await isCrossing(zone, transition, now))) return;
    const event: GeoEvent = {clientId: clientId(), zone, transition, at};
    const location = await lastKnownLocation();
    if (location) event.location = location;
    await changeQueue(queue => [...queue, event].slice(-QUEUE_MAX));
    await flushAutoQueue();
  } catch {
    // Never let a task throw: the OS may stop calling it.
  }
}

// ---- Sending ----

// The ERP relay turns every panel failure into one error (HTTP 417), "Messenger is unavailable"
// and "Messenger is busy. Try again shortly." included, so its text tells a hiccup (keep the
// events) from a refusal of the events themselves (Back Office, a bad event: drop them, or they
// would jam the queue for good). The same test the outbox uses.
const refused = (error: unknown) => !transient(error);

// The signed-in session, also when the OS started the app only for a task: on Android nothing
// mounts the session provider then, so the saved session is read here.
async function signedIn(): Promise<Session | null> {
  if (sessionKnown()) return currentSession();
  return loadSavedSession();
}

let flushing: Promise<StaffStatus | null> | null = null;
// Sends the queue in order, 100 at a time. One flush at a time; a call during one shares it.
export function flushAutoQueue(): Promise<StaffStatus | null> {
  if (!flushing) {
    flushing = sendQueue()
      .catch(() => null)
      .finally(() => {
        flushing = null;
      });
  }
  return flushing;
}

async function sendQueue(): Promise<StaffStatus | null> {
  if (!(await readQueue()).length) return null;
  // No session: keep the events for when someone signs in.
  const session = await signedIn();
  if (!session) return null;
  // Events kept over an expired sign-in belong to that person only.
  const owner = await AsyncStorage.getItem(OWNER_KEY).catch(() => null);
  if (owner) {
    if (owner !== session.user) await changeQueue(() => []);
    await AsyncStorage.removeItem(OWNER_KEY).catch(() => undefined);
  }
  let last: StaffStatus | null = null;
  // Events that arrive while sending join the next round; the cap stops a runaway loop.
  for (let round = 0; round < QUEUE_MAX / BATCH + 2; round++) {
    const batch = (await readQueue()).slice(0, BATCH);
    if (!batch.length) break;
    const sent = new Set(batch.map(e => e.clientId));
    try {
      const result = await relay<{status: StaffStatus}>('status.geo', {events: batch});
      if (result?.status) last = result.status;
    } catch (error) {
      if (!refused(error)) break; // offline, busy or the panel restarting: keep them for next time
    }
    await changeQueue(queue => queue.filter(e => !sent.has(e.clientId)));
  }
  return last;
}

// ---- Zones ----

async function readView(): Promise<AutoView | null> {
  try {
    const raw = await AsyncStorage.getItem(VIEW_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function stopZones(): Promise<void> {
  try {
    if (await Location.hasStartedGeofencingAsync(AUTO_ZONES_TASK)) {
      await Location.stopGeofencingAsync(AUTO_ZONES_TASK);
    }
  } catch {
    // Not running, or the OS already dropped it.
  }
  await AsyncStorage.removeItem(ZONES_KEY).catch(() => undefined);
}

const validZone = (z: any): z is AutoZone =>
  !!z &&
  (z.kind === 'office' || z.kind === 'home') &&
  typeof z.id === 'string' &&
  !!z.id &&
  Number.isFinite(z.lat) &&
  Number.isFinite(z.lng) &&
  Number.isFinite(z.radius) &&
  z.radius > 0;

// The background push task only for people who turned automatic status on. Once registered,
// Android starts the app's JavaScript for every push that reaches Expo, which nobody else needs.
let pushTaskOn: boolean | null = null;
async function syncPushTask(on: boolean): Promise<void> {
  if (pushTaskOn === on) return;
  const n = Notifications as any;
  try {
    if (on) {
      if (typeof n.registerTaskAsync !== 'function') return;
      await n.registerTaskAsync(AUTO_PUSH_TASK);
    } else {
      const tm = taskManager();
      const registered = tm?.isTaskRegisteredAsync ? await tm.isTaskRegisteredAsync(AUTO_PUSH_TASK) : true;
      if (registered && typeof n.unregisterTaskAsync === 'function') await n.unregisterTaskAsync(AUTO_PUSH_TASK);
    }
    pushTaskOn = on;
  } catch {
    // Registering failed: the next view tries again. Unregistering failed: it wasn't there.
    if (!on) pushTaskOn = false;
  }
}

let applyChain: Promise<unknown> = Promise.resolve();
// Starts, refreshes or stops watching to match the panel's view. `force` registers the zones again
// even when they look unchanged (the panel noticed the phone went quiet).
function apply(view: AutoView | undefined | null, force: boolean): Promise<void> {
  const run = applyChain.then(async () => {
    if (!autoStatusSupported()) return;
    // Kept so a push can act on it without the network.
    if (view) await AsyncStorage.setItem(VIEW_KEY, JSON.stringify(view));
    else await AsyncStorage.removeItem(VIEW_KEY);
    await syncPushTask(!!view?.available && view.consented);
    const zones = view?.available ? view.zones.filter(validZone).slice(0, MAX_REGIONS) : [];
    const wanted =
      !!view?.available &&
      trackingNow(view) &&
      zones.length > 0 &&
      (await backgroundPermission()) === 'granted';
    if (!wanted) return stopZones();
    const regions: Location.LocationRegion[] = zones.map(z => ({
      identifier: `${z.kind}:${z.id}`,
      latitude: z.lat,
      longitude: z.lng,
      radius: z.radius,
      notifyOnEnter: true,
      notifyOnExit: true,
    }));
    const hash = JSON.stringify(regions);
    const running = await Location.hasStartedGeofencingAsync(AUTO_ZONES_TASK).catch(() => false);
    if (!force && running && (await AsyncStorage.getItem(ZONES_KEY)) === hash) return;
    // Starting again replaces the regions of a running task.
    await Location.startGeofencingAsync(AUTO_ZONES_TASK, regions);
    await AsyncStorage.setItem(ZONES_KEY, hash);
  });
  applyChain = run.catch(() => undefined);
  return run.catch(() => undefined);
}

export function applyAutoView(view: AutoView | undefined | null): Promise<void> {
  return apply(view, false);
}

// ---- Permission and consent ----

export async function backgroundPermission(): Promise<'granted' | 'foreground-only' | 'denied'> {
  if (!autoStatusSupported()) return 'denied';
  try {
    if ((await Location.getBackgroundPermissionsAsync()).granted) return 'granted';
    return (await Location.getForegroundPermissionsAsync()).granted ? 'foreground-only' : 'denied';
  } catch {
    return 'denied';
  }
}

// Foreground first, then background: Android 11+ only offers "Allow all the time" in Settings,
// and only to an app that already has "While using".
export async function requestBackgroundPermission(): Promise<'granted' | 'foreground-only' | 'denied'> {
  if (!autoStatusSupported()) return 'denied';
  try {
    let foreground = await Location.getForegroundPermissionsAsync();
    if (!foreground.granted) foreground = await Location.requestForegroundPermissionsAsync();
    if (!foreground.granted) return 'denied';
    if ((await Location.getBackgroundPermissionsAsync()).granted) return 'granted';
    return (await Location.requestBackgroundPermissionsAsync()).granted ? 'granted' : 'foreground-only';
  } catch {
    return backgroundPermission();
  }
}

// Yes or no to the automatic status. Turning it off stops watching at once, even before the
// panel hears about it. Throws when the panel can't be reached, so the screen can say so.
export async function setAutoConsent(accept: boolean, consentVersion: string): Promise<StaffStatus> {
  if (!accept) {
    await stopZones();
    await syncPushTask(false);
  }
  const {status} = await relay<{status: WithAuto}>('status.consent', {
    accept,
    version: consentVersion,
    platform: Platform.OS,
  });
  await applyAutoView(status?.auto);
  return status;
}

// ---- Pushes ----

async function refreshFromPanel(fallback?: (view: AutoView | null) => AutoView | null, force = false) {
  try {
    const {status} = await relay<{status: WithAuto}>('status.get', {});
    await apply(status?.auto, force);
  } catch {
    // Offline: act on the last view the panel gave.
    if (fallback) await apply(fallback(await readView()), force);
  }
}

// What a tracking push means for the saved view when the panel can't be asked: on from now
// (today's check-in), or off.
function followPush(view: AutoView | null, on: boolean): AutoView | null {
  if (!view?.available) return view;
  const since = on ? (trackingNow({...view, tracking: true}) ? view.since : new Date().toISOString()) : view.since;
  return {...view, tracking: on, since};
}

// The panel's status pushes: tracking on or off (check-in / check-out), "Status is on", and a
// wake-up after 30 quiet minutes. Anything else is not ours.
export async function handleStatusPush(data: Record<string, unknown> | undefined | null): Promise<void> {
  try {
    if (!autoStatusSupported()) return;
    const type = data?.type;
    if (type === 'status-track' || type === 'status-on') {
      const on = type === 'status-on' || data?.on === true;
      if (!(await signedIn())) {
        // No session to ask the panel with: follow the push from the saved view (none after a
        // sign-out). Events wait in the queue until they can go.
        await apply(followPush(await readView(), on), false);
        return;
      }
      await refreshFromPanel(view => followPush(view, on));
      await flushAutoQueue();
    } else if (type === 'status-wake') {
      await flushAutoQueue();
      if (!(await signedIn())) return;
      // Registered again even when unchanged: the OS can drop a running task's zones (a reboot,
      // location switched off and on). The start-up reports that follow are filtered (isCrossing).
      await refreshFromPanel(view => view, true);
    }
  } catch {
    // A push must never crash a background start.
  }
}

// The data of a push as the background notification task gets it: Android puts it as a JSON
// string under data.body or data.dataString; iOS as an object in data.body or data itself.
export function pushData(payload: any): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object') return null;
  // A tap on a notification's button: statusNotifications.ts handles those.
  if ('actionIdentifier' in payload) return null;
  const inner = payload.data && typeof payload.data === 'object' ? payload.data : {};
  const candidates = [
    inner.dataString,
    inner.body,
    inner.data,
    inner,
    payload.body,
    payload.notification?.request?.content?.data,
    payload.notification?.data,
  ];
  for (const candidate of candidates) {
    let value = candidate;
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value);
      } catch {
        continue;
      }
    }
    if (value && typeof value === 'object' && typeof value.type === 'string') return value;
  }
  return null;
}

// ---- Start ----

let registered = false;
// Defines both background tasks. Runs at the top of index.js, before anything else, because the
// OS can start the app just to run one of them. Never throws: older builds have no task manager.
export function registerAutoStatusTasks(): void {
  if (registered) return;
  registered = true;
  try {
    const tm = taskManager();
    if (!tm || !autoStatusSupported()) return;
    tm.defineTask(AUTO_ZONES_TASK, ({data, error}) => onZoneEvent(data, error));
    tm.defineTask(AUTO_PUSH_TASK, ({data, error}) =>
      error ? undefined : handleStatusPush(pushData(data)),
    );
    // The push task itself is registered only for people who turned automatic status on.
    readView()
      .then(view => syncPushTask(!!view?.available && view.consented))
      .catch(() => undefined);
    // Events left from a moment without network go when the app is next opened, and a view left
    // from another day (the check-out push never came) stops watching.
    AppState.addEventListener?.('change', state => {
      if (state !== 'active') return;
      flushAutoQueue();
      readView()
        .then(view => (view?.available && view.tracking && !trackingNow(view) ? apply(view, false) : undefined))
        .catch(() => undefined);
    });
    // Signing out (or someone else signing in) must not carry this person's zones over. Their
    // events go only on "Sign out": an expired sign-in keeps them for when the same person is back.
    onBeforeSignOut(async wipe => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([flushAutoQueue(), new Promise(resolve => (timer = setTimeout(resolve, 5000)))]);
      clearTimeout(timer);
      await stopZones();
      await syncPushTask(false);
      await AsyncStorage.multiRemove([VIEW_KEY, PLACE_KEY]).catch(() => undefined);
      if (wipe) {
        await changeQueue(() => []).catch(() => undefined);
        await AsyncStorage.removeItem(OWNER_KEY).catch(() => undefined);
      } else {
        const user = currentSession()?.user;
        if (user) await AsyncStorage.setItem(OWNER_KEY, user).catch(() => undefined);
      }
    });
  } catch {
    // An older build, or a task manager that refused: the app works as before.
  }
}
