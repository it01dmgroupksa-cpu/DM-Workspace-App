import AsyncStorage from '@react-native-async-storage/async-storage';
import RNBlobUtil from 'react-native-blob-util';

// Profile and group pictures saved on the phone, so lists draw them at once instead of
// downloading them again (and flashing initials) on every start and scroll.
// - Each picture is kept under a stable name: a person's photo by its address without any
//   query, a group picture by the group and the picture's file (its link is signed and
//   changes every few hours, the picture does not).
// - The index (name -> file) is read once when Messenger starts, so a row finds its file on
//   its first render.
// - A picture older than a day is downloaded again in the background; the old file shows
//   until the new one is in.
// - At most MAX_FILES pictures and MAX_BYTES in all: the least recently shown go first.
// - Two downloads at a time.
// - Signing out of Messenger on purpose clears it all (outbox.ts wipe).

const INDEX = 'messenger.avatars';
const MAX_FILES = 400;
const MAX_BYTES = 60 * 1048576;
// A bigger picture (an original phone photo) is left to the network: not worth the space.
const MAX_FILE_BYTES = 5 * 1048576;
const STALE_AFTER = 24 * 3_600_000;
const PARALLEL = 2;

// file: its name in the folder. The folder's full path changes when the iPhone app is
// updated from the App Store, so it is never saved.
type Entry = {file: string; at: number; used: number; size: number};
const entries = new Map<string, Entry>();
const dir = () => `${RNBlobUtil.fs.dirs.CacheDir}/messenger-avatars`;
let loading: Promise<void> | null = null;
// Bumped by a clear: a download that started before it is thrown away.
let generation = 0;

// A stable name for a picture. Group pictures: the group and the picture's file id
// (".../files/<id>?t=..."), so a new link for the same picture is the same entry.
export function avatarKey(url: string, groupId?: string) {
  const base = url.split(/[?#]/)[0];
  return groupId ? `group:${groupId}:${base.split('/').pop() || base}` : base;
}

export function loadAvatars() {
  if (!loading)
    loading = AsyncStorage.getItem(INDEX)
      .then(raw => {
        const saved = raw ? JSON.parse(raw) : {};
        for (const [key, e] of Object.entries<Entry>(saved || {}))
          if (e?.file && !entries.has(key)) entries.set(key, e);
      })
      .catch(() => {
        /* unreadable: start empty */
      });
  return loading;
}

// The saved file for a picture (file://…), or null. Marks it as just shown.
export function avatarFile(key: string) {
  const e = entries.get(key);
  if (!e) return null;
  e.used = Date.now();
  return `file://${dir()}/${e.file}`;
}

// Called whenever a picture is shown: downloads it when it isn't saved yet, or is a day old.
export function keepAvatar(key: string, url: string) {
  if (!/^https?:\/\//i.test(url)) return;
  const e = entries.get(key);
  if (e && Date.now() - e.at < STALE_AFTER) return;
  if (waiting.has(key)) return;
  waiting.add(key);
  queued.set(key, url);
  pump();
}

// The saved file did not open (the phone cleared its cache): forget it.
export function forgetAvatar(key: string) {
  const e = entries.get(key);
  if (!e) return;
  entries.delete(key);
  RNBlobUtil.fs.unlink(`${dir()}/${e.file}`).catch(() => {});
  saveSoon();
}

export async function clearAvatars() {
  generation++;
  entries.clear();
  queued.clear();
  waiting.clear();
  loading = null;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  await AsyncStorage.removeItem(INDEX).catch(() => {});
  await RNBlobUtil.fs.unlink(dir()).catch(() => {});
}

// ---------- downloads ----------
const queued = new Map<string, string>(); // key -> url, in order
const waiting = new Set<string>(); // queued or downloading
let running = 0;
function pump() {
  while (running < PARALLEL && queued.size) {
    const [key, url] = queued.entries().next().value as [string, string];
    queued.delete(key);
    running++;
    download(key, url)
      .catch(() => {
        /* the network copy still shows; tried again next time */
      })
      .finally(() => {
        waiting.delete(key);
        running--;
        pump();
      });
  }
}

// Short, file-safe names from the key (two different string hashes together).
function fileName(key: string) {
  let a = 5381;
  let b = 52711;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    a = (a * 33) ^ c;
    b = (b * 31 + c) | 0;
  }
  return `${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
}

async function download(key: string, url: string) {
  const started = generation;
  const folder = dir();
  if (!(await RNBlobUtil.fs.isDir(folder).catch(() => false)))
    await RNBlobUtil.fs.mkdir(folder).catch(() => {});
  // A new file each time, so a picture refreshed today never shows yesterday's from memory.
  const file = `${fileName(key)}-${Date.now().toString(36)}`;
  const path = `${folder}/${file}`;
  const res = await RNBlobUtil.config({path, timeout: 20_000}).fetch(
    'GET',
    url.replace(/ /g, '%20'),
  );
  const info = res.info();
  const type = String(
    Object.entries(info.headers || {}).find(
      ([k]) => k.toLowerCase() === 'content-type',
    )?.[1] || '',
  );
  const size = Number((await RNBlobUtil.fs.stat(path).catch(() => null))?.size || 0);
  // Not a picture: an error page, a sign-in page, an empty or oversized answer.
  if (
    info.status !== 200 ||
    /^text\/|json/i.test(type) ||
    !size ||
    size > MAX_FILE_BYTES ||
    started !== generation
  ) {
    await RNBlobUtil.fs.unlink(path).catch(() => {});
    return;
  }
  const old = entries.get(key);
  entries.set(key, {file, at: Date.now(), used: old?.used || Date.now(), size});
  if (old) RNBlobUtil.fs.unlink(`${folder}/${old.file}`).catch(() => {});
  trim();
  saveSoon();
}

// Over the limits: the least recently shown pictures go.
function trim() {
  let bytes = 0;
  for (const e of entries.values()) bytes += e.size || 0;
  if (entries.size <= MAX_FILES && bytes <= MAX_BYTES) return;
  const oldest = [...entries.entries()].sort((x, y) => x[1].used - y[1].used);
  for (const [key, e] of oldest) {
    if (entries.size <= MAX_FILES && bytes <= MAX_BYTES) break;
    entries.delete(key);
    bytes -= e.size || 0;
    RNBlobUtil.fs.unlink(`${dir()}/${e.file}`).catch(() => {});
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function saveSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    AsyncStorage.setItem(INDEX, JSON.stringify(Object.fromEntries(entries))).catch(
      () => {},
    );
  }, 2000);
}
