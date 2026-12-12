// Message search, as in WhatsApp: what matches a search, where in the text, and stepping
// through the matches of a chat. Case-insensitive; Arabic is matched without its short vowels
// and tatweel, with the alef forms (ا أ إ آ ٱ), ي/ى and ه/ة counted as the same letter. The
// panel's search (lib/messenger/store.ts, searchPattern) folds the same way.
import type {Message} from './types';
import type {Run} from './richtext';
import {t} from './i18n';

// Shorter searches find too much (and the panel refuses them).
export const MIN_QUERY = 2;

// Arabic short vowels and the other combining marks (U+064B–U+065F), the superscript alef,
// and tatweel: left out of both the text and the search.
const MARK = /[ً-ٰٟـ]/;
const FOLD: Record<string, string> = {
  'أ': 'ا',
  'إ': 'ا',
  'آ': 'ا',
  'ٱ': 'ا',
  'ى': 'ي',
  'ة': 'ه',
};

// The text as searched, and where each of its characters came from in the original (so a
// match can be shown on the text as written).
export function fold(text: string): {text: string; at: number[]} {
  let out = '';
  const at: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (MARK.test(ch)) continue;
    let folded = FOLD[ch] || ch.toLowerCase();
    // A letter that lowercases to two (rare) stays as it is: one character for one.
    if (folded.length !== 1) folded = ch;
    out += folded;
    at.push(i);
  }
  return {text: out, at};
}
export const normalize = (text: string) => fold(text).text;

export type Range = [start: number, end: number];
// Where the search is in the text, as written: each match from its first character to just
// after its last, short vowels on the last letter included.
export function findRanges(text: string, query: string): Range[] {
  const q = normalize(query.trim());
  if (!q || !text) return [];
  const {text: folded, at} = fold(text);
  const out: Range[] = [];
  let from = 0;
  for (;;) {
    const i = folded.indexOf(q, from);
    if (i < 0) return out;
    let end = at[i + q.length - 1] + 1;
    while (end < text.length && MARK.test(text[end])) end++;
    out.push([at[i], end]);
    from = i + q.length;
  }
}

// The text cut into pieces, with the matches marked (for names and result snippets).
export function highlightParts(text: string, query: string) {
  const parts: {text: string; hit: boolean}[] = [];
  let last = 0;
  for (const [start, end] of query ? findRanges(text, query) : []) {
    if (start > last) parts.push({text: text.slice(last, start), hit: false});
    parts.push({text: text.slice(start, end), hit: true});
    last = end;
  }
  if (last < text.length || !parts.length) parts.push({text: text.slice(last), hit: false});
  return parts;
}

// A result's text: from a little before the first match when the match is further in (with
// "…"), so it shows in a line or two.
export function snippet(text: string, query: string, before = 30) {
  const flat = text.replace(/\s+/g, ' ').trim();
  // The panel's results already start near the match.
  if (flat.startsWith('…')) return flat;
  const first = findRanges(flat, query)[0];
  if (!first || first[0] <= before + 10) return flat;
  let start = first[0] - before;
  // Start at a word when one begins near.
  const space = flat.indexOf(' ', start);
  if (space >= 0 && space < first[0] && space - start < 15) start = space + 1;
  return '…' + flat.slice(start);
}

// A rich text's runs (bold, links…) with the matches marked: a run with a match in it is cut
// in pieces, each keeping its look. A link, number or email cut keeps its whole text (whole)
// for opening it.
export type MarkedRun = Run & {hit?: boolean; whole?: string};
export function markRuns(runs: Run[], query: string): MarkedRun[] {
  const ranges = findRanges(runs.map(r => r.text).join(''), query);
  if (!ranges.length) return runs;
  const out: MarkedRun[] = [];
  let pos = 0;
  for (const run of runs) {
    const start = pos;
    const end = pos + run.text.length;
    pos = end;
    const cuts = new Set<number>([start, end]);
    for (const [a, b] of ranges) {
      if (a > start && a < end) cuts.add(a);
      if (b > start && b < end) cuts.add(b);
    }
    const points = [...cuts].sort((x, y) => x - y);
    for (let k = 0; k < points.length - 1; k++) {
      const from = points[k];
      const to = points[k + 1];
      const hit = ranges.some(([a, b]) => a <= from && to <= b);
      if (points.length === 2) out.push(hit ? {...run, hit} : run);
      else
        out.push({
          ...run,
          text: run.text.slice(from - start, to - start),
          ...(hit ? {hit} : {}),
          whole: run.text,
        });
    }
  }
  return out;
}

// The file name a message can be found by: photos and documents, not stickers or voice notes.
export function searchName(m: Message) {
  if (m.sticker || m.kind === 'voice') return '';
  return m.file?.name || m.upload?.name || '';
}
// Whether a message matches, and by what: its text (a caption, a poll's question, or the
// translation shown) or its file's name. Deleted messages, voice notes and the chat's own
// notices never match.
export function messageMatch(m: Message, query: string): 'text' | 'file' | null {
  const q = normalize(query.trim());
  if (q.length < MIN_QUERY || m.deleted || m.kind === 'system' || m.kind === 'voice') return null;
  if (m.body && normalize(m.body).includes(q)) return 'text';
  if (m.translation?.body && normalize(m.translation.body).includes(q)) return 'text';
  const name = searchName(m);
  if (name && normalize(name).includes(q)) return 'file';
  return null;
}

// One match: enough to order it and go to it. The panel's results carry more (body, file…).
export type Hit = {id: string; createdAt: string};
const when = (h: Hit) => +new Date(h.createdAt);
// Newest first, as the panel orders them (time, then id).
export const newestFirst = (a: Hit, b: Hit) =>
  when(b) - when(a) || (b.id < a.id ? -1 : b.id > a.id ? 1 : 0);

// The messages on this phone that match, newest first. `skip`: messages not shown (from
// someone I blocked).
export function localHits(list: Message[], query: string, skip?: (m: Message) => boolean) {
  const out: Message[] = [];
  for (const m of list) if (messageMatch(m, query) && !skip?.(m)) out.push(m);
  return out.sort(newestFirst);
}
// The matches among the messages saved on this phone (a chunk at a time, read from disk by
// the chat cache), newest first. Stops reading once `limit` are found. Same rules as
// messageMatch: deleted, system and voice messages never match; a short query finds nothing.
export async function searchCached(
  messages: AsyncIterable<Message[]>,
  query: string,
  limit = 50,
  // True once the search is stale: it stops before reading its next chunk.
  cancelled?: () => boolean,
): Promise<Message[]> {
  const out: Message[] = [];
  if (normalize(query.trim()).length < MIN_QUERY) return out;
  for await (const chunk of messages) {
    for (const m of chunk) if (messageMatch(m, query)) out.push(m);
    if (out.length >= limit || cancelled?.()) break;
  }
  return out.sort(newestFirst).slice(0, limit);
}
// What this phone found and what the panel found, once each, newest first. The phone's copy
// of a message wins (it is what the chat shows).
export function mergeHits<T extends Hit>(mine: T[], theirs: T[]): T[] {
  const seen = new Set(mine.map(h => h.id));
  return [...mine, ...theirs.filter(h => !seen.has(h.id))].sort(newestFirst);
}

// ---------- stepping through a chat's matches ----------
// Matches are numbered from the newest (0). ▲ goes to an older one, ▼ to a newer one; both
// stop at the ends.
export const older = (index: number, total: number) =>
  total ? Math.min(index + 1, total - 1) : -1;
export const newer = (index: number, total: number) =>
  total ? Math.max(index - 1, 0) : -1;
// After the matches change (the panel's arrived, a message was deleted): the same message if
// it is still a match, otherwise the place it was at.
export function keepPlace(ids: string[], current: string | null, index: number) {
  if (!ids.length) return -1;
  const found = current ? ids.indexOf(current) : -1;
  if (found >= 0) return found;
  return Math.max(0, Math.min(index, ids.length - 1));
}
// "3 of 17", counted from the newest.
export const counter = (index: number, total: number) =>
  total && index >= 0 ? t('x.of.y', {i: index + 1, n: total}) : t('search.no.results');
