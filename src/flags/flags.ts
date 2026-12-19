import AsyncStorage from '@react-native-async-storage/async-storage';
import {useEffect, useSyncExternalStore} from 'react';

// Feature flags from the panel (its page "Feature flags"): Messenger's bootstrap carries this person's flags as
// {key: on/off}. The phone keeps the last ones it got, so a page a flag shows is in the sidebar at the next start
// before Messenger has connected. A key the panel didn't send gives the screen's own default: an older panel
// sends no flags at all, and a deleted flag is simply absent.
//
// This repository is public, so it lists no staff: who sees a staff-only page is a flag the panel decides.

// The flags the app reads. The panel lists the same keys (lib/platform/feature-flag-definitions.ts there).
export const FLAG = {
  // The CEO Command Centre page in the sidebar (the CEO accounts).
  ceoCommandCentre: 'app.ceo_command_centre',
  // Customer Visit Photo for people who are not salesmen (testers); salesmen see it by their ERP role.
  customerVisits: 'app.customer_visits',
  // Collection Visit Photo (the collection team; the panel accepts the photos only from them).
  collectionVisits: 'app.collection_visits',
} as const;

const KEY = 'durar.flags';
type Saved = {user: string; flags: Record<string, boolean>};

let saved: Saved | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const norm = (user: unknown) => String(user ?? '').trim().toLowerCase();
const notify = () => listeners.forEach(fn => fn());

// Only {key: boolean} counts; anything else (an older panel, a broken answer) is not flags.
function clean(flags: unknown): Record<string, boolean> | null {
  if (!flags || typeof flags !== 'object' || Array.isArray(flags)) return null;
  const out: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(flags as Record<string, unknown>))
    if (typeof value === 'boolean') out[key] = value;
  return out;
}

// The saved flags, read once per app start. The bootstrap's answer wins if it came first.
export function loadFlags(): Promise<void> {
  if (!loading)
    loading = AsyncStorage.getItem(KEY)
      .then(text => {
        if (saved || !text) return;
        const parsed = JSON.parse(text);
        const flags = clean(parsed?.flags);
        if (flags && norm(parsed?.user)) {
          saved = {user: norm(parsed.user), flags};
          notify();
        }
      })
      .catch(() => {});
  return loading;
}

// Messenger's bootstrap, for the person signed in to Messenger. No flags in it (an older panel): the last ones stay.
export function setFlags(user: string | null | undefined, flags: unknown) {
  const next = clean(flags);
  if (!next || !norm(user)) return;
  saved = {user: norm(user), flags: next};
  AsyncStorage.setItem(KEY, JSON.stringify(saved)).catch(() => {});
  notify();
}

// The employee chose to sign out of Messenger: their flags leave the phone.
export async function clearFlags() {
  saved = null;
  notify();
  await AsyncStorage.removeItem(KEY).catch(() => {});
}

// A flag's value, or the fallback when the panel didn't send it. With a user: only that person's flags count
// (another employee's, still saved on a shared phone, give the fallback).
export function flagValue(key: string, fallback: boolean, user?: string | null): boolean {
  if (!saved) return fallback;
  if (user !== undefined && norm(user) !== saved.user) return fallback;
  const value = saved.flags[key];
  return typeof value === 'boolean' ? value : fallback;
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

// useFlag('app.new_feature', false): re-renders when the flags change. Pass the signed-in ERP user to make sure
// the flags are this person's.
export function useFlag(key: string, fallback: boolean, user?: string | null): boolean {
  useEffect(() => {
    loadFlags();
  }, []);
  return useSyncExternalStore(subscribe, () => flagValue(key, fallback, user));
}
