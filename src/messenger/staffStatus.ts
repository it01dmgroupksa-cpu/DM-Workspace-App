import {useCallback, useEffect, useRef, useState} from 'react';
import {AppState} from 'react-native';
import {relay} from './api';
import {applyAutoView, flushAutoQueue, setAutoConsent} from './autoStatus';
import type {AutoView} from './autoStatus';
import {currentFix} from './location';
import {onStatusChanged} from './statusNotifications';
import type {MessageLocation} from './types';

// The staff status pill in the chat-list top bar (panel lib/messenger/staff-status.ts, 2026-12-17).
// Lunch, Break and Prayer out/in for everyone; Market out / Office in for salesmen; Collection out /
// Office in for the collection team. The panel decides what is allowed (its `allowed` list) and keeps
// the order: nobody can go out twice, and from the market (or collection) only Lunch out, Prayer out
// and Office in work.
// Each tap carries where the phone is. The activity groups and ERP get it after the undo window.
// Automatic status (2026-12-17): between check-in and check-out the phone reports office/home zone
// crossings and the panel sets the status itself; the phone never decides one (autoStatus.ts).

export type StaffAction =
  | 'lunch_out'
  | 'lunch_in'
  | 'break_out'
  | 'break_in'
  | 'prayer_out'
  | 'prayer_in'
  | 'market_out'
  | 'collection_out'
  | 'office_in';
export type StaffState =
  | 'office'
  | 'lunch'
  | 'break'
  | 'prayer'
  | 'market'
  | 'collection'
  | 'market_prayer'
  | 'collection_prayer'
  // Lunch taken from the market or collection: looks like lunch, Lunch in returns to the work.
  | 'market_lunch'
  | 'collection_lunch';
export type AutoReason = 'left_office' | 'reached_office' | 'home_lunch' | 'left_home' | 'corrected';
export type StaffStatus = {
  state: StaffState;
  since: string | null;
  workSince: string | null;
  roles: {salesman: boolean; collector: boolean};
  allowed: StaffAction[];
  reportsTo: string | null;
  last: {id: string; action: StaffAction; at: string; undoUntil: string} | null;
  // The latest change today was automatic (and not taken back): the pill offers "Not right".
  lastAuto?: {batchId: string; action: StaffAction; at: string; reason: AutoReason | null} | null;
  // Missing on an older panel; {available:false} where automatic status isn't offered.
  auto?: AutoView;
};

// The one action that brings someone back (the strip's button and the sheet's big button).
export const BACK: Record<StaffState, StaffAction | null> = {
  office: null,
  lunch: 'lunch_in',
  break: 'break_in',
  prayer: 'prayer_in',
  market: 'office_in',
  collection: 'office_in',
  market_prayer: 'prayer_in',
  collection_prayer: 'prayer_in',
  market_lunch: 'lunch_in',
  collection_lunch: 'lunch_in',
};

export type Look = {bg: string; fg: string; dot: string};
// Colours from the mockup: each state its own light fill and dark text (4.5:1 or better).
export const LOOK: Record<'lunch' | 'break' | 'prayer' | 'market' | 'collection', Look> = {
  lunch: {bg: '#fef0c7', fg: '#93370d', dot: '#f79009'},
  break: {bg: '#cff9fe', fg: '#0b4a57', dot: '#06aed4'},
  prayer: {bg: '#ebe9fe', fg: '#4a1fb8', dot: '#7a5af8'},
  market: {bg: '#dce6fd', fg: '#163da4', dot: '#2f6cf6'},
  collection: {bg: '#d1fadf', fg: '#05603a', dot: '#17b26a'},
};
// Prayer or lunch taken from the market / collection looks like prayer or lunch.
export const lookOf = (state: StaffState): Look | null =>
  state === 'office'
    ? null
    : LOOK[
        state.endsWith('_prayer') ? 'prayer' : state.endsWith('_lunch') ? 'lunch' : (state as keyof typeof LOOK)
      ] ?? null;
// The work someone is out on under a prayer or lunch ('market_lunch' -> 'market'), else null.
export const workOf = (state: StaffState): 'market' | 'collection' | null =>
  state.startsWith('market') ? 'market' : state.startsWith('collection') ? 'collection' : null;

// Geofencing follows what the panel said (on, off, which zones). Fire and forget: a phone without
// the native module, or a failing call, must never break the pill.
function syncAuto(status: StaffStatus | null | undefined) {
  if (!status) return;
  try {
    Promise.resolve(applyAutoView(status.auto)).catch(() => {});
  } catch {
    // Older build: nothing to start.
  }
}

// How long Undo stays on screen; the panel allows it for 60 seconds.
export const UNDO_MS = 6000;

export class NoLocation extends Error {}

// Where the phone is, or NoLocation with the reason (permission refused, location off, no fix).
// Gives up after 15 seconds so a tap never hangs indoors.
export async function tapLocation(): Promise<MessageLocation> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const fix = await Promise.race([
      currentFix(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), 15000);
      }),
    ]);
    return fix.location;
  } catch (error: any) {
    throw new NoLocation(error?.message === 'timeout' ? '' : String(error?.message || ''));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// The person's status: read when the chat list opens and each time the app comes back to the front.
// null while unknown, and when this ERP's relay is older than the pill (the pill then stays hidden).
export function useStaffStatus(enabled: boolean) {
  const [status, setStatus] = useState<StaffStatus | null>(null);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );
  // Every answer from the panel carries the whole status: show it and match geofencing to it.
  const take = useCallback((next: StaffStatus | null | undefined) => {
    if (!next) return next;
    if (alive.current) setStatus(next);
    syncAuto(next);
    return next;
  }, []);
  const refresh = useCallback(async () => {
    try {
      const {status: next} = await relay<{status: StaffStatus}>('status.get', {});
      take(next);
    } catch {
      // Offline, an older ERP relay, or Back Office staff (403): keep what we had.
    }
  }, [take]);
  // Back in front: zone crossings saved while offline go first, so the read after shows them.
  const resume = useCallback(async () => {
    try {
      take(await flushAutoQueue());
    } catch {
      // Still offline: they stay queued.
    }
    await refresh();
  }, [refresh, take]);
  useEffect(() => {
    if (!enabled) return;
    refresh();
    const sub = AppState.addEventListener('change', s => s === 'active' && resume());
    // The day rolls over and reminders bring people back: read again now and then.
    const every = setInterval(refresh, 5 * 60_000);
    // A status push or a notification button changed it: read it again (or take the one sent).
    const off = onStatusChanged(next => (next ? take(next) : refresh()));
    return () => {
      sub.remove();
      clearInterval(every);
      off();
    };
  }, [enabled, refresh, resume, take]);
  const tap = useCallback(
    async (action: StaffAction, location?: MessageLocation) => {
      const {status: next} = await relay<{status: StaffStatus}>('status.tap', {
        action,
        ...(location ? {location} : {}),
      });
      return take(next) as StaffStatus;
    },
    [take],
  );
  const undo = useCallback(
    async (tapId: string) => {
      const {status: next} = await relay<{status: StaffStatus}>('status.undo', {tapId});
      return take(next) as StaffStatus;
    },
    [take],
  );
  // "Not right" on an automatic change: the panel takes it back or corrects it.
  const reject = useCallback(
    async (batchId: string) => {
      const {status: next} = await relay<{status: StaffStatus}>('status.reject', {batchId});
      return take(next) as StaffStatus;
    },
    [take],
  );
  // "Yes, at lunch" / "Yes, a break" keep the change; "Work errand" notes a work trip on a Break out.
  const answer = useCallback(
    async (batchId: string, reply: 'yes' | 'errand') => {
      const {status: next} = await relay<{status: StaffStatus}>('status.answer', {batchId, answer: reply});
      return take(next) as StaffStatus;
    },
    [take],
  );
  // Turns automatic status on (with the policy version the person read) or off.
  const consent = useCallback(
    async (accept: boolean) => {
      const auto = status?.auto;
      const version = auto && auto.available ? auto.consentVersion : '1';
      const next = await setAutoConsent(accept, version);
      if (alive.current && next) setStatus(next);
      return next;
    },
    [status],
  );
  return {status, refresh, tap, undo, reject, answer, consent};
}
