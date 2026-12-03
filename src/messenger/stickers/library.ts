import AsyncStorage from '@react-native-async-storage/async-storage';
import RNBlobUtil from 'react-native-blob-util';
import {Asset} from 'expo-asset';
import {PACK, type PackSticker} from './pack';

// Stickers, as in WhatsApp: kept on this phone for this employee. Company (the set uploaded on
// the panel, first in the tray), Recent (the last 30 sent), Favourites (starred, from the tray
// or from a sticker someone sent), My stickers (made from a photo, or a received sticker that
// was starred), and the built-in pack. Sending uploads the picture; the panel turns it into the
// 512 x 512 WebP everyone sees. A company sticker is sent by its id, with no upload.

export type StickerSource = 'company' | 'pack' | 'mine' | 'saved';
export type CompanySticker = {id: string; name: string; url: string};
export type Sticker = {
  id: string;
  source: StickerSource;
  // What the tray shows: a file on the phone, or the bundled picture.
  uri?: string;
  asset?: number;
  emoji?: string;
};
type Saved = {id: string; path: string; source: 'mine' | 'saved'; addedAt: string};
export type StickerData = {saved: Saved[]; favourites: string[]; recent: string[]};
export type StickerTab = 'company' | 'recent' | 'favourites' | 'mine' | 'pack';

export const MAX_RECENT = 30;
export const MAX_SAVED = 200;
const EMPTY: StickerData = {saved: [], favourites: [], recent: []};

// ---- the rules, kept pure so they can be tested ----
export function withRecent(data: StickerData, id: string): StickerData {
  return {...data, recent: [id, ...data.recent.filter(x => x !== id)].slice(0, MAX_RECENT)};
}
export function withFavourite(data: StickerData, id: string, on: boolean): StickerData {
  const rest = data.favourites.filter(x => x !== id);
  return {...data, favourites: on ? [id, ...rest] : rest};
}
export function withoutSticker(data: StickerData, id: string): StickerData {
  return {
    saved: data.saved.filter(s => s.id !== id),
    favourites: data.favourites.filter(x => x !== id),
    recent: data.recent.filter(x => x !== id),
  };
}
// The id a received sticker is kept under: its file on the panel.
export const receivedId = (fileId: string) => 'file:' + fileId;
// A company sticker's id in Recent and Favourites.
export const companyId = (id: string) => 'company:' + id;
const safe = (value: string) => value.replace(/[^\w.@-]+/g, '_');
const fileUri = (path: string) => 'file://' + path;
const plain = (uri: string) => decodeURIComponent(uri.replace(/^file:\/\//, ''));

export function createStickerLibrary(
  user: string,
  onChange: () => void,
  // The company set from the panel (bootstrap); asking may refresh links that are getting old.
  company: () => CompanySticker[] = () => [],
) {
  const key = `messenger.${user}.stickers`;
  const dir = `${RNBlobUtil.fs.dirs.DocumentDir}/stickers/${safe(user)}`;
  const pack = new Map<string, PackSticker>(PACK.map(p => [p.id, p]));
  let data: StickerData = EMPTY;
  let loaded: Promise<void> | null = null;

  function load() {
    if (!loaded)
      loaded = AsyncStorage.getItem(key)
        .then(raw => {
          if (raw) data = {...EMPTY, ...(JSON.parse(raw) as StickerData)};
        })
        .catch(() => {})
        .then(() => onChange());
    return loaded;
  }
  function save(next: StickerData) {
    data = next;
    onChange();
    AsyncStorage.setItem(key, JSON.stringify(data)).catch(() =>
      console.warn('Messenger could not save stickers to the phone.'),
    );
  }
  async function ensureDir() {
    if (!(await RNBlobUtil.fs.isDir(dir))) await RNBlobUtil.fs.mkdir(dir);
  }
  function byId(id: string): Sticker | null {
    if (id.startsWith('company:')) {
      const c = company().find(x => companyId(x.id) === id);
      return c ? {id, source: 'company', uri: c.url, emoji: c.name || undefined} : null;
    }
    const p = pack.get(id);
    if (p) return {id, source: 'pack', asset: p.asset, emoji: p.emoji};
    const s = data.saved.find(x => x.id === id);
    return s ? {id, source: s.source, uri: fileUri(s.path)} : null;
  }
  const present = (ids: string[]) => ids.map(byId).filter((s): s is Sticker => !!s);

  function list(tab: StickerTab): Sticker[] {
    if (tab === 'pack') return PACK.map(p => byId(p.id)!);
    if (tab === 'company') return present(company().map(c => companyId(c.id)));
    if (tab === 'recent') return present(data.recent);
    if (tab === 'favourites') return present(data.favourites);
    return present(data.saved.map(s => s.id));
  }
  const isFavourite = (id: string) => data.favourites.includes(id);
  function setFavourite(id: string, on: boolean) {
    save(withFavourite(data, id, on));
  }
  function used(id: string) {
    save(withRecent(data, id));
  }
  async function keep(id: string, source: 'mine' | 'saved', fill: (path: string) => Promise<void>, ext: string) {
    if (data.saved.length >= MAX_SAVED)
      throw new Error(`You can keep up to ${MAX_SAVED} stickers. Remove some first.`);
    await ensureDir();
    const path = `${dir}/${safe(id)}-${Date.now()}.${ext}`;
    await fill(path);
    save({...data, saved: [{id, path, source, addedAt: new Date().toISOString()}, ...data.saved.filter(s => s.id !== id)]});
    return byId(id)!;
  }
  // A new sticker from a photo on the phone (already cropped square by the picker).
  function addFromFile(uri: string, mime: string) {
    const id = 'mine:' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const ext = /png/.test(mime) ? 'png' : /webp/.test(mime) ? 'webp' : /gif/.test(mime) ? 'gif' : 'jpg';
    return keep(
      id,
      'mine',
      async path => {
        await RNBlobUtil.fs.cp(plain(uri), path);
      },
      ext,
    );
  }
  // A sticker someone sent, kept on this phone (starring it does this first).
  async function saveReceived(fileId: string, url: string) {
    const id = receivedId(fileId);
    const have = byId(id);
    if (have) return have;
    return keep(
      id,
      'saved',
      async path => {
        const res = await RNBlobUtil.config({path}).fetch('GET', url);
        if (res.info().status !== 200) {
          await RNBlobUtil.fs.unlink(path).catch(() => {});
          throw new Error('The sticker could not be saved.');
        }
      },
      'webp',
    );
  }
  // After a made-from-photo sticker is sent, keep the panel's small WebP instead of the photo.
  async function replaceWith(id: string, url: string) {
    const old = data.saved.find(s => s.id === id);
    if (!old || old.path.endsWith('.webp')) return;
    await ensureDir();
    const path = `${dir}/${safe(id)}-${Date.now()}.webp`;
    const res = await RNBlobUtil.config({path}).fetch('GET', url);
    if (res.info().status !== 200) return void RNBlobUtil.fs.unlink(path).catch(() => {});
    save({...data, saved: data.saved.map(s => (s.id === id ? {...s, path} : s))});
    RNBlobUtil.fs.unlink(old.path).catch(() => {});
  }
  function remove(id: string) {
    const s = data.saved.find(x => x.id === id);
    save(withoutSticker(data, id));
    if (s) RNBlobUtil.fs.unlink(s.path).catch(() => {});
  }
  // The file to upload for a sticker: a saved one's file, or the bundled picture copied out.
  async function fileFor(sticker: Sticker) {
    let uri = sticker.uri;
    if (sticker.source === 'pack' && sticker.asset) {
      const asset = Asset.fromModule(sticker.asset);
      await asset.downloadAsync();
      uri = asset.localUri || asset.uri;
    }
    if (!uri) throw new Error('This sticker is not on the phone any more.');
    const path = plain(uri);
    const size = Number((await RNBlobUtil.fs.stat(path).catch(() => null))?.size) || 0;
    if (!size) throw new Error('This sticker is not on the phone any more.');
    const ext = path.split('.').pop()?.toLowerCase() || 'webp';
    const mime = ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    return {uri: uri.startsWith('file://') || !uri.startsWith('/') ? uri : fileUri(uri), name: `sticker.${ext}`, mime, size};
  }
  return {load, list, byId, isFavourite, setFavourite, used, addFromFile, saveReceived, replaceWith, remove, fileFor};
}
export type StickerLibrary = ReturnType<typeof createStickerLibrary>;
