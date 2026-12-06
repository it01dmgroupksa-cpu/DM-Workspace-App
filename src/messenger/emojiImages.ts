import {Platform} from 'react-native';
import {EMOJI_BY_VERSION, EMOJI_FILE, EMOJI_MAX_LENGTH, TEXT_DEFAULT} from './emojiTable';

// Emoji the phone can't draw show as "?" or an empty box. Where that can happen, Messenger
// draws them as small pictures instead (Twemoji, CC BY 4.0, served by the panel):
// - Android 10 and older: every emoji (their emoji fonts are old and vary by maker);
// - newer phones: only emoji newer than the phone's system font.

export const EMOJI_IMAGE_BASE = 'https://panel.durar.ai/emoji/72/';

type Info = {version: number; file: string};
const FE0F = 0xfe0f;
const hex = (cp: number) => cp.toString(16);

let table: Map<string, Info> | null = null;
let textDefault: Set<string> | null = null;
function load() {
  if (table) return table;
  table = new Map();
  for (const [v, list] of Object.entries(EMOJI_BY_VERSION)) {
    const version = Number(v);
    for (const written of list.split(' ')) {
      const key = written.split('-').filter(c => c !== 'fe0f').join('-');
      const file = EMOJI_FILE[key] || (written.includes('-200d-') ? written : key);
      table.set(key, {version, file});
    }
  }
  textDefault = new Set(TEXT_DEFAULT.split(' '));
  return table;
}

// The newest emoji version the system draws, by Android API level and iOS version.
export function systemEmojiVersion(os = Platform.OS, version: string | number = Platform.Version): number {
  if (os === 'android') {
    const api = Number(version) || 0;
    const steps: [number, number][] = [
      [37, 17], [36, 16], [35, 15.1], [34, 15], [33, 14], [31, 13.1], [30, 13], [29, 12], [28, 11], [26, 5],
    ];
    for (const [min, v] of steps) if (api >= min) return v;
    return 4;
  }
  if (os === 'ios') {
    const [major, minor] = String(version).split('.').map(n => Number(n) || 0);
    const at = major * 100 + minor;
    const steps: [number, number][] = [
      [2604, 17], [1804, 16], [1704, 15.1], [1604, 15], [1504, 14], [1405, 13.1], [1402, 13], [1302, 12], [1201, 11],
    ];
    for (const [min, v] of steps) if (at >= min) return v;
    return 5;
  }
  return 99; // web and the rest: the browser's own emoji
}

// Every emoji as a picture (old Android), or only those newer than `maxVersion`.
export type ImageMode = {all: boolean; maxVersion: number};
export function imageModeFor(os = Platform.OS, version: string | number = Platform.Version): ImageMode {
  return {
    all: os === 'android' && (Number(version) || 0) <= 29,
    maxVersion: systemEmojiVersion(os, version),
  };
}
export const IMAGE_MODE = imageModeFor();

export type Segment = {text: string} | {text: string; emoji: string; file: string; version: number};

// Could an emoji start here? (Cheap test before the table look-up.)
const maybe = (cp: number) =>
  cp >= 0x203c || cp === 0x23 || cp === 0x2a || (cp >= 0x30 && cp <= 0x39) || cp === 0xa9 || cp === 0xae;

// The text split into plain parts and emoji (longest match first, so 👨‍👩‍👧 is one emoji,
// not three). A character that is text by default (©) counts only when U+FE0F follows it.
export function segments(text: string): Segment[] {
  const map = load();
  const cps = Array.from(text);
  const codes = cps.map(c => c.codePointAt(0) || 0);
  const out: Segment[] = [];
  let plain = '';
  let i = 0;
  while (i < cps.length) {
    if (!maybe(codes[i])) {
      plain += cps[i++];
      continue;
    }
    let key = '';
    let count = 0;
    let best = -1;
    let bestKey = '';
    for (let j = i; j < cps.length && count < EMOJI_MAX_LENGTH; j++) {
      if (codes[j] === FE0F) continue;
      // Letters, digits and spaces never continue an emoji (only joiners, modifiers, tags, keycaps).
      if (j > i && codes[j] < 0x200d) break;
      key = key ? `${key}-${hex(codes[j])}` : hex(codes[j]);
      count++;
      if (map.has(key)) {
        best = j + 1;
        bestKey = key;
      }
    }
    if (best > 0 && textDefault!.has(bestKey) && codes[i + 1] !== FE0F) best = -1;
    if (best < 0) {
      plain += cps[i++];
      continue;
    }
    while (best < cps.length && codes[best] === FE0F) best++;
    if (plain) out.push({text: plain});
    plain = '';
    const info = map.get(bestKey)!;
    const written = cps.slice(i, best).join('');
    out.push({text: written, emoji: written, file: info.file, version: info.version});
    i = best;
  }
  if (plain) out.push({text: plain});
  return out;
}

// Whether this emoji is drawn as a picture on this phone.
export const asImage = (version: number, mode: ImageMode = IMAGE_MODE) =>
  mode.all || version > mode.maxVersion;

export const emojiUrl = (file: string) => `${EMOJI_IMAGE_BASE}${file}.png`;

// Fast check: nothing to change (no emoji this phone needs as a picture).
export function needsImages(text: string, mode: ImageMode = IMAGE_MODE) {
  if (!text || (!mode.all && mode.maxVersion >= 17)) return false;
  for (const s of segments(text)) if ('emoji' in s && asImage(s.version, mode)) return true;
  return false;
}
