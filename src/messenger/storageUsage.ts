import RNBlobUtil from 'react-native-blob-util';

// What Messenger takes on this phone, for Settings › Storage. Read only: nothing here deletes
// anything (the phone clears its cache folder by itself when space runs low, and the chat
// cache keeps itself under its budget, outbox.ts).
// - chats: the messages saved on the phone (from the chat cache's own byte count);
// - media: the app's cache folder (photos and videos shown, files opened or shared, uploads
//   in progress), without downloaded app updates (an APK isn't chat media);
// - waiting: files copied for messages not sent yet (outbox.ts keepFile);
// - stickers: stickers made on this phone.

type Entry = {path: string; size?: string | number; type?: string};
export type FsLike = {
  lstat(path: string): Promise<Entry[]>;
  dirs: {CacheDir: string; DocumentDir: string};
};

// A folder's size with everything inside it, reading at most `limit` entries (a cache can hold
// thousands of small files): `partial` when it stopped early, so the size is at least that.
// A missing folder is 0. `skip`: folders left out, by full path.
export async function folderBytes(
  path: string,
  fs: FsLike = RNBlobUtil.fs as unknown as FsLike,
  limit = 20_000,
  skip: string[] = [],
): Promise<{bytes: number; partial: boolean}> {
  const left = new Set(skip.map(trimSlash));
  let bytes = 0;
  let seen = 0;
  const queue = [trimSlash(path)];
  while (queue.length) {
    const dir = queue.shift()!;
    let entries: Entry[];
    try {
      entries = await fs.lstat(dir);
    } catch {
      continue; // not there, or not readable
    }
    for (const e of entries) {
      if (++seen > limit) return {bytes, partial: true};
      if (e.type === 'directory') {
        const inner = trimSlash(e.path);
        if (!left.has(inner)) queue.push(inner);
      } else bytes += Number(e.size) || 0;
    }
  }
  return {bytes, partial: false};
}
const trimSlash = (p: string) => String(p || '').replace(/\/+$/, '');

export type StorageUsage = {
  chats: {bytes: number; count: number};
  media: {bytes: number; partial: boolean};
  waiting: number;
  stickers: number;
};
export async function storageUsage(
  savedChats: () => Promise<{bytes: number; chats: number}>,
  fs: FsLike = RNBlobUtil.fs as unknown as FsLike,
): Promise<StorageUsage> {
  const {CacheDir, DocumentDir} = fs.dirs;
  const [chats, media, waiting, stickers] = await Promise.all([
    savedChats().catch(() => ({bytes: 0, chats: 0})),
    folderBytes(CacheDir, fs, undefined, [`${trimSlash(CacheDir)}/updates`]),
    folderBytes(`${trimSlash(DocumentDir)}/messenger-outbox`, fs),
    folderBytes(`${trimSlash(DocumentDir)}/stickers`, fs),
  ]);
  return {
    chats: {bytes: chats.bytes, count: chats.chats},
    media,
    waiting: waiting.bytes,
    stickers: stickers.bytes,
  };
}
