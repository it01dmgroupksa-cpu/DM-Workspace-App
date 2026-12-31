import {AppState, Platform} from 'react-native';
import RNBlobUtil from 'react-native-blob-util';
import {logError} from './errorLog';

// Android stops an app that keeps the processor busy in the background ("excessive cpu", 2% over 5 minutes), and its
// report doesn't say what was busy. So: the processor time of each of the app's threads (Linux keeps it in
// /proc/self/task) is read when the app leaves the screen and again when it is back, and time away that was busier
// than it should be goes to the error log with the busiest threads by name. Nothing runs in between.

export type Threads = Map<string, {name: string; ticks: number}>;
type Snapshot = {at: number; threads: Threads};
const TASKS = '/proc/self/task';
const TICK_MS = 10; // Android counts processor time in hundredths of a second
const MIN_AWAY_MS = 3 * 60_000;
const BUSY_PERCENT = 2; // Android's own limit
const TOP = 6;

// "1234 (mqt_v_js) S 1 …": the name can hold spaces and brackets; utime and stime are fields 14 and 15.
export function parseStat(stat: string): {name: string; ticks: number} | null {
  const open = stat.indexOf('(');
  const close = stat.lastIndexOf(')');
  if (open < 0 || close < open) return null;
  const rest = stat.slice(close + 1).trim().split(/\s+/);
  const ticks = Number(rest[11]) + Number(rest[12]);
  return Number.isFinite(ticks) ? {name: stat.slice(open + 1, close), ticks} : null;
}

// What was busy between two readings; null when the time away was short or quiet. A thread that ended meanwhile is
// not counted; one that started meanwhile counts whole.
export function busyThreads(before: Snapshot, after: Snapshot) {
  const away = after.at - before.at;
  if (away < MIN_AWAY_MS) return null;
  let total = 0;
  const byName = new Map<string, number>();
  for (const [id, now] of after.threads) {
    const then = before.threads.get(id);
    const ms = (now.ticks - (then && then.name === now.name ? then.ticks : 0)) * TICK_MS;
    if (ms <= 0) continue;
    total += ms;
    byName.set(now.name, (byName.get(now.name) || 0) + ms);
  }
  const percent = Math.round((1000 * total) / away) / 10;
  if (percent < BUSY_PERCENT) return null;
  const top = [...byName]
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP)
    .map(([name, ms]) => `${name} ${(ms / 1000).toFixed(1)}s`)
    .join(', ');
  return {percent, awaySeconds: Math.round(away / 1000), cpuSeconds: Math.round(total / 1000), top};
}

async function read(): Promise<Snapshot | null> {
  try {
    const at = Date.now();
    const threads: Threads = new Map();
    const ids: string[] = await RNBlobUtil.fs.ls(TASKS);
    await Promise.all(
      ids.map(async id => {
        // A thread can end between the list and the reading.
        const stat = await RNBlobUtil.fs.readFile(`${TASKS}/${id}/stat`, 'utf8').catch(() => '');
        const thread = parseStat(String(stat));
        if (thread) threads.set(id, thread);
      }),
    );
    return threads.size ? {at, threads} : null;
  } catch {
    return null;
  }
}

let started = false;
export function startBackgroundCpu() {
  if (started || Platform.OS !== 'android') return;
  started = true;
  let left: Promise<Snapshot | null> | null = null;
  AppState.addEventListener('change', async state => {
    if (state === 'background') {
      left = read();
      return;
    }
    if (state !== 'active' || !left) return;
    const before = left;
    left = null;
    const [a, b] = await Promise.all([before, read()]);
    const busy = a && b && busyThreads(a, b);
    if (busy) logError('other', new Error('Android: the app was busy in the background'), busy);
  });
}
