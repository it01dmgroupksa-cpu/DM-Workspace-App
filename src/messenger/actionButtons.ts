// Group action buttons (Check in / Check out / Prayer out / Prayer in): the panel gives a group a button set
// (lib/messenger/action-buttons.ts). A tap is private: nothing is posted in the chat; the group's admins read
// the logs. These are the rules the bar and the logs share, and the logs request.
// Order: Check in → (Prayer out → Prayer in)… → Check out. The panel holds the same rules (action-presets.ts)
// and refuses a tap that doesn't fit, with the reason; here the bar greys those buttons out first.
import {relay} from './api';
import {formatTime, language, t} from './i18n';
import type {ActionButton, Conversation, Person} from './types';

export type Tap = {id: string; user: string; button: string; label: string; at: string};
export type TapLogs = {taps: Tap[]; members: string[]; people: Record<string, Person>};
// office: in / prayer / out. shift (Log in / Break): off (not logged in today) / in / break / done (logged out).
export type TapState = 'in' | 'prayer' | 'out' | 'off' | 'break' | 'done';
export type DayState = Exclude<TapState, 'off'>;
export type Rules = Conversation['buttonRules'];
// People using the buttons are already in the office: before the first tap, or once the last tap is older than
// this, they count as in the office. Then Check out → Check in, and Prayer out → Prayer in, as often as needed.
export const STALE_HOURS = 16;

export const buttonLabel = (b: ActionButton) => (language() === 'ar' ? b.labelAr || b.label : b.label);
export const tapTime = (iso: string) => formatTime(new Date(iso), {hour: '2-digit', minute: '2-digit', hour12: false});

// Where I am now, from my last tap in this group.
// shift rules: a daily time clock on the Riyadh day (UTC+3): before today's first tap, not logged in.
export function myState(last: Conversation['lastTap'] | undefined, now = new Date(), rules?: Rules): TapState {
  if (rules === 'shift') return !last || riyadhDay(last.at) !== riyadhDay(now) ? 'off' : dayState(last);
  if (!last || stale(last, now)) return 'in';
  return dayState(last);
}
const riyadhDay = (at: string | Date) => new Date(new Date(at).getTime() + 3 * 3600_000).toISOString().slice(0, 10);
const stale = (last: {at: string}, now: Date) => now.getTime() - new Date(last.at).getTime() > STALE_HOURS * 3600_000;
// Why a button can't be pressed now (null: it can). The same words as the panel's refusal().
export function refusal(button: string, state: TapState): string | null {
  const REFUSED: Record<string, Partial<Record<TapState, Parameters<typeof t>[0]>>> = {
    check_in: {in: 'acts.no.in.twice', prayer: 'acts.no.in.prayer'},
    check_out: {out: 'acts.no.out.twice', prayer: 'acts.no.out.prayer'},
    prayer_out: {out: 'acts.no.check.in.first', prayer: 'acts.no.prayer.twice'},
    prayer_in: {in: 'acts.no.not.prayer', out: 'acts.no.not.prayer'},
    log_in: {in: 'acts.no.login.twice', break: 'acts.no.login.break', done: 'acts.no.done'},
    break_out: {off: 'acts.no.login.first', break: 'acts.no.break.twice', done: 'acts.no.done'},
    break_in: {off: 'acts.no.login.first', in: 'acts.no.not.break', done: 'acts.no.done'},
    log_out: {off: 'acts.no.login.first', break: 'acts.no.logout.break', done: 'acts.no.done'},
  };
  const key = REFUSED[button]?.[state];
  return key ? t(key) : null;
}
// "In office since 09:02" · "At prayer since 12:14" · "Checked out at 18:05"; just "In office" before the first tap.
export function stateLine(last: Conversation['lastTap'] | undefined, now = new Date(), rules?: Rules) {
  const state = myState(last, now, rules);
  if (rules === 'shift') {
    if (state === 'off' || !last) return {state, text: t('acts.off')};
    const at = {time: tapTime(last.at)};
    return {state, text: t(state === 'in' ? 'acts.since.logged.in' : state === 'break' ? 'acts.since.break' : 'acts.since.done', at)};
  }
  if (!last || stale(last, now)) return {state, text: t('acts.in')};
  const time = tapTime(last.at);
  return {state, text: t(state === 'in' ? 'acts.since.in' : state === 'prayer' ? 'acts.since.prayer' : 'acts.since.out', {time})};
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
// A person's place from a tap: prayer out → at prayer, check out → out, anything else → in.
export function dayState(last: {button: string}): DayState {
  if (last.button === 'prayer_out') return 'prayer';
  if (last.button === 'check_out') return 'out';
  if (last.button === 'break_out') return 'break';
  if (last.button === 'log_out') return 'done';
  return 'in';
}
// The states the logs count, in order, for a set's rules.
export const statesOf = (rules?: Rules): DayState[] => (rules === 'shift' ? ['in', 'break', 'done'] : ['in', 'prayer', 'out']);
// One row per person who tapped that day (nobody is listed as "not in yet"), with their state from their
// last tap that day, however early it was.
export function summarize(logs: Pick<TapLogs, 'taps'>) {
  const last = new Map<string, Tap>();
  for (const tap of logs.taps) last.set(tap.user, tap);
  const users = [...new Set(logs.taps.map(x => x.user))];
  const rows = users.map(user => ({
    user,
    state: dayState(last.get(user)!),
    taps: logs.taps.filter(x => x.user === user),
  }));
  const counts: Record<DayState, number> = {in: 0, prayer: 0, out: 0, break: 0, done: 0};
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
