import {useCallback, useEffect, useRef, useState} from 'react';
import {AppState} from 'react-native';
import {relay} from './api';
import {currentFix} from './location';
import type {MessageLocation} from './types';

// The staff status pill in the chat-list top bar (panel lib/messenger/staff-status.ts, 2026-12-17).
// Lunch, Break and Prayer out/in for everyone; Market out / Office in for salesmen; Collection out /
// Office in for the collection team. The panel decides what is allowed (its `allowed` list) and keeps
// the order: nobody can go out twice, and from the market (or collection) only Lunch out, Prayer out
// and Office in work.
// Each tap carries where the phone is. The activity groups and ERP get it after the undo window.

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
  // Lunch out from the market / collection (panel 2026-12-17); Lunch in goes back to the market.
  | 'market_lunch'
  | 'collection_lunch';
export type StaffStatus = {
  state: StaffState;
  since: string | null;
  workSince: string | null;
  roles: {salesman: boolean; collector: boolean};
  allowed: StaffAction[];
  reportsTo: string | null;
  last: {id: string; action: StaffAction; at: string; undoUntil: string} | null;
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
    : LOOK[state.endsWith('_prayer') ? 'prayer' : state.endsWith('_lunch') ? 'lunch' : (state as keyof typeof LOOK)] ?? null;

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
  const refresh = useCallback(async () => {
    try {
      const {status: next} = await relay<{status: StaffStatus}>('status.get', {});
      if (alive.current) setStatus(next);
    } catch {
      // Offline, or an older ERP relay: keep what we had.
    }
  }, []);
  useEffect(() => {
    if (!enabled) return;
    refresh();
    const sub = AppState.addEventListener('change', s => s === 'active' && refresh());
    // The day rolls over and reminders bring people back: read again now and then.
    const every = setInterval(refresh, 5 * 60_000);
    return () => {
      sub.remove();
      clearInterval(every);
    };
  }, [enabled, refresh]);
  const tap = useCallback(async (action: StaffAction, location?: MessageLocation) => {
    const {status: next} = await relay<{status: StaffStatus}>('status.tap', {
      action,
      ...(location ? {location} : {}),
    });
    if (alive.current) setStatus(next);
    return next;
  }, []);
  const undo = useCallback(async (tapId: string) => {
    const {status: next} = await relay<{status: StaffStatus}>('status.undo', {tapId});
    if (alive.current) setStatus(next);
    return next;
  }, []);
  return {status, refresh, tap, undo};
}
