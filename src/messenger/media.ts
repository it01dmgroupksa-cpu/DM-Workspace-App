import {relay} from './api';
import {pieces} from './mentions';
import type {FileInfo, Message, Person} from './types';

// A chat's photos and videos (the viewer's gallery), documents and links: the panel's
// messages.media operation, and the small rules the gallery and the "Media, links and
// docs" screen share.

export type MediaKind = 'media' | 'docs' | 'links';
export type Cursor = {at: string; id: string};
export type MediaCounts = {media: number; docs: number; links: number};
export type MediaPage = {
  messages: Message[];
  more: boolean;
  cursor: Cursor | null;
  // Only with the first page (no `before`).
  counts?: MediaCounts;
};

// Newer panels add a poster frame and a length to a video's file; older ones don't.
export type MediaFile = FileInfo & {thumbnail?: string; duration?: number};

export const isPdf = (f?: FileInfo | null) => f?.mime === 'application/pdf';
export const isVideo = (f?: FileInfo | null) => /^video\//.test(f?.mime || '');

// What the viewer swipes through: photos and videos already on the server, in the order the
// chat shows them. Not stickers, voice notes, PDFs or other files (Bubble opens those
// differently), and nothing still sending (it has no link yet).
export function inGallery(m: Message) {
  const f = m.file;
  return (
    !!f?.url &&
    !m.deleted &&
    !m.sticker &&
    !m.pending &&
    !m.failed &&
    (m.kind === 'image' || (m.kind !== 'voice' && isVideo(f)))
  );
}

export function cursorOf(m: Message): Cursor {
  return {at: m.cursor || new Date(m.createdAt).toISOString(), id: m.id};
}
// True when a comes before b in the chat (the panel's order: time, then id).
export function before(a: Message, b: Message) {
  const x = cursorOf(a);
  const y = cursorOf(b);
  const at = +new Date(x.at) - +new Date(y.at);
  return at ? at < 0 : x.id < y.id;
}

// The viewer keeps its pages newest first, so older pages are only ever added at the end
// and the page on screen keeps its place. Adds what is older than the last page, once.
export function appendOlder(pages: Message[], found: Message[]) {
  const last = pages[pages.length - 1];
  const seen = new Set(pages.map(m => m.id));
  const fresh = new Map<string, Message>();
  for (const m of found)
    if (!seen.has(m.id) && (!last || before(m, last))) fresh.set(m.id, m);
  const older = [...fresh.values()].sort((a, b) =>
    before(a, b) ? 1 : before(b, a) ? -1 : 0,
  );
  return older.length ? [...pages, ...older] : pages;
}

// Web addresses in a message, as Bubble underlines them.
export function linksOf(text: string) {
  return pieces(text || '', [])
    .filter(p => p.kind === 'link')
    .map(p => p.text);
}
export function hostOf(url: string) {
  return url.replace(/^https?:\/\//i, '').split(/[/?#]/)[0];
}
// Where a swipe ends: the next page when it went far or fast enough and there is one there.
// Pages are newest first and older ones sit to the left, so a swipe to the right goes back
// in time (a higher index), as in WhatsApp.
export function snapTarget(
  index: number,
  count: number,
  translationX: number,
  velocityX: number,
  width: number,
) {
  'worklet';
  const far = Math.abs(translationX) > width * 0.22;
  const fast = Math.abs(velocityX) > 550;
  if (!far && !fast) return index;
  const target = (fast ? velocityX : translationX) > 0 ? index + 1 : index - 1;
  return target < 0 || target >= count ? index : target;
}

// One page of a chat's media, documents or links, newest first. The senders join the
// people the app knows, like the chat's own pages.
export async function fetchMedia(
  people: Map<string, Person>,
  conversationId: string,
  kind: MediaKind,
  options: {before?: Cursor; limit?: number} = {},
): Promise<MediaPage> {
  const result = await relay<{
    messages: Message[];
    more: boolean;
    cursor: Cursor | null;
    people?: Record<string, Person>;
    counts?: MediaCounts;
  }>('messages.media', {
    conversationId,
    kind,
    ...(options.before ? {before: options.before} : {}),
    ...(options.limit ? {limit: options.limit} : {}),
  });
  for (const [user, p] of Object.entries(result.people || {}))
    if (!people.get(user)?.employee) people.set(user, {...people.get(user), ...p});
  return {
    messages: result.messages || [],
    more: !!result.more,
    cursor: result.cursor || null,
    counts: result.counts,
  };
}

// File links are signed for an hour. A Messenger that can sign one again (freshFile) is used
// when a link has run out; without it the old link is all there is.
type Fresh = (m: Message) => Promise<FileInfo>;
export function freshFileOf(messenger: object): Fresh | undefined {
  const fresh = (messenger as {freshFile?: Fresh}).freshFile;
  return typeof fresh === 'function' ? fresh.bind(messenger) : undefined;
}

// A panel or ERP script from before messages.media answers this; the gallery then pages
// through the chat itself.
export const notAvailable = (error: any) =>
  /operation is not available/i.test(error?.message || '');
