// Group action buttons (Check in / Check out / Prayer out / Prayer in): the panel gives a group a button set
// (lib/messenger/action-buttons.ts). A tap is private: nothing is posted in the chat; the group's admins read
// the logs. These are the rules the bar and the logs share, and the logs request.
import {relay} from './api';
import {formatTime, language} from './i18n';
import type {ActionButton, Conversation, Person} from './types';

export type Tap = {id: string; user: string; button: string; label: string; at: string};
export type TapLogs = {taps: Tap[]; members: string[]; people: Record<string, Person>};
export type TapState = 'in' | 'prayer' | 'out' | 'none';

export const buttonLabel = (b: ActionButton) => (language() === 'ar' ? b.labelAr || b.label : b.label);
export const tapTime = (iso: string) => formatTime(new Date(iso), {hour: '2-digit', minute: '2-digit', hour12: false});

export function sameDay(iso: string | null | undefined, now = new Date()) {
  return !!iso && new Date(iso).toDateString() === now.toDateString();
}
// The button to show filled: my last tap, if it was today (my local day).
export function filledButton(c: Pick<Conversation, 'lastTap'>, now = new Date()) {
  return c.lastTap && sameDay(c.lastTap.at, now) ? c.lastTap : null;
}
// The phone's own local day, `offset` days from today: midnight to the next midnight.
export function dayRange(offset: number, now = new Date()) {
  const from = new Date(now);
  from.setHours(0, 0, 0, 0);
  from.setDate(from.getDate() + offset);
  const to = new Date(from);
  to.setDate(to.getDate() + 1);
  return {from, to};
}
export function tapState(last: Tap | undefined): TapState {
  if (!last) return 'none';
  if (last.button === 'prayer_out') return 'prayer';
  if (last.button === 'check_out') return 'out';
  return 'in';
}
// One row per member (and anyone who tapped and has left since), with their state from their last tap.
export function summarize(logs: Pick<TapLogs, 'taps' | 'members'>) {
  const last = new Map<string, Tap>();
  for (const tap of logs.taps) last.set(tap.user, tap);
  const users = [...new Set([...logs.members, ...logs.taps.map(x => x.user)])];
  const rows = users.map(user => ({
    user,
    state: tapState(last.get(user)),
    taps: logs.taps.filter(x => x.user === user),
  }));
  const counts: Record<TapState, number> = {in: 0, prayer: 0, out: 0, none: 0};
  for (const r of rows) counts[r.state]++;
  return {rows, counts};
}
// Tab-separated, so it pastes into Excel as a table.
export function logsText(logs: Pick<TapLogs, 'taps'>, name: (user: string) => string) {
  return [['Time', 'Person', 'Button'], ...logs.taps.map(x => [tapTime(x.at), name(x.user), x.label])]
    .map(r => r.join('\t'))
    .join('\n');
}
export async function loadTapLogs(conversationId: string, offset: number) {
  const {from, to} = dayRange(offset);
  return relay<TapLogs>('actions.logs', {conversationId, from: from.toISOString(), to: to.toISOString()});
}
