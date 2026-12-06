import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {AppState} from 'react-native';
import {relay} from './api';
import {loadCallsSeen, saveCallsSeen} from './outbox';
import type {Messenger} from './store';
import type {Call} from './types';
import {t} from './i18n';

// The Calls tab: this employee's calls from the panel (calls.list, 100 a page, newest
// first), repeated calls folded into one row as in WhatsApp, and the tab's badge for calls
// missed since it was last opened.

const PAGE = 100;

export type CallDirection = 'outgoing' | 'incoming' | 'missed';
// Missed: someone called me and I never answered on any device. Declined counts too (red,
// as in WhatsApp), but only calls that simply rang out count for the badge.
export function callDirection(call: Call, me: string): CallDirection {
  if (call.startedBy === me) return 'outgoing';
  const mine = call.members.find(m => m.user === me)?.state;
  return call.endedAt && mine !== 'joined' && mine !== 'left'
    ? 'missed'
    : 'incoming';
}
const rangOut = (call: Call, me: string) =>
  callDirection(call, me) === 'missed' &&
  call.members.find(m => m.user === me)?.state !== 'declined';

export function missedSince(calls: Call[], me: string, seenAt: number | null) {
  if (seenAt === null) return 0;
  return calls.filter(
    c => rangOut(c, me) && new Date(c.startedAt).getTime() > seenAt,
  ).length;
}

export type CallRow = {
  key: string;
  call: Call; // the newest of the row
  direction: CallDirection;
  count: number;
};
// Calls one after another with the same chat, the same direction, on the same day, make
// one row: "Sara Ali (3)".
export function callRows(calls: Call[], me: string): CallRow[] {
  const rows: CallRow[] = [];
  for (const call of calls) {
    const direction = callDirection(call, me);
    const prev = rows[rows.length - 1];
    if (
      prev &&
      prev.call.conversationId === call.conversationId &&
      prev.direction === direction &&
      new Date(prev.call.startedAt).toDateString() ===
        new Date(call.startedAt).toDateString()
    )
      prev.count++;
    else rows.push({key: call.id, call, direction, count: 1});
  }
  return rows;
}

// The other person in a direct call (the chat's peer when the phone knows the chat).
export function callPeer(call: Call, me: string, peer?: string | null) {
  return (
    peer ||
    call.members.find(m => m.user !== me)?.user ||
    (call.startedBy !== me ? call.startedBy : null)
  );
}

// The list and its badge. Lives with the chat list, so the badge counts while the Chats
// tab shows; refreshed when a call ends and when the app comes back to the front.
export function useCallHistory(messenger: Messenger) {
  const me = messenger.me;
  const [calls, setCalls] = useState<Call[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const [seenAt, setSeenAt] = useState<number | null>(null);
  const busy = useRef(false);
  const alive = useRef(true);
  const list = useRef<Call[]>([]);

  const refresh = useCallback(async () => {
    try {
      const result = await relay<{calls?: Call[]}>('calls.list');
      if (!alive.current) return;
      const page = Array.isArray(result?.calls) ? result.calls : [];
      list.current = page;
      setCalls(page);
      setMore(page.length >= PAGE);
      setError('');
    } catch (e: any) {
      if (alive.current) setError(e?.message || t('calls.load.failed'));
    } finally {
      if (alive.current) setLoaded(true);
    }
  }, []);

  const pull = useCallback(async () => {
    setRefreshing(true);
    await refresh();
    if (alive.current) setRefreshing(false);
  }, [refresh]);

  const loadMore = useCallback(async () => {
    const last = list.current[list.current.length - 1];
    if (!more || busy.current || !last) return;
    busy.current = true;
    setLoadingMore(true);
    try {
      const result = await relay<{calls?: Call[]}>('calls.list', {
        before: {at: last.startedAt, id: last.id},
      });
      if (!alive.current) return;
      const known = new Set(list.current.map(c => c.id));
      const page = (Array.isArray(result?.calls) ? result.calls : []).filter(
        c => !known.has(c.id),
      );
      // An older panel ignores "before" and answers the first page again: nothing new.
      list.current = [...list.current, ...page];
      setCalls(list.current);
      setMore(page.length >= PAGE);
    } catch {
      /* the next scroll to the end tries again */
    } finally {
      busy.current = false;
      if (alive.current) setLoadingMore(false);
    }
  }, [more]);

  // The badge counts from when the tab was last opened. The first time ever, from now:
  // a new Calls tab doesn't greet anyone with a year of missed calls.
  useEffect(() => {
    loadCallsSeen(me).then(at => {
      if (!alive.current) return;
      if (at === null) {
        const now = Date.now();
        saveCallsSeen(me, now);
        setSeenAt(now);
      } else setSeenAt(at);
    });
  }, [me]);

  useEffect(() => {
    alive.current = true;
    refresh();
    let timer: ReturnType<typeof setTimeout> | null = null;
    // A call that ended: a moment later, so the panel has recorded how it ended.
    const off = messenger.onCalls(call => {
      if (!call.endedAt || timer) return;
      timer = setTimeout(() => {
        timer = null;
        refresh();
      }, 1500);
    });
    const app = AppState.addEventListener('change', next => {
      if (next === 'active') refresh();
    });
    return () => {
      alive.current = false;
      off();
      app.remove();
      if (timer) clearTimeout(timer);
    };
  }, [messenger, refresh]);

  const markSeen = useCallback(() => {
    const now = Date.now();
    setSeenAt(now);
    saveCallsSeen(me, now);
  }, [me]);

  const missed = useMemo(() => missedSince(calls, me, seenAt), [calls, me, seenAt]);
  return {calls, loaded, refreshing, loadingMore, more, error, missed, pull, loadMore, markSeen};
}
export type CallHistory = ReturnType<typeof useCallHistory>;
