import type {FileInfo, Message} from './types';

type Linked = {url?: string; expiresAt?: string};

// The panel signs each file link for one viewer, and the link stops working when it expires
// (lib/messenger/store.ts signedFileLink: at least 18 hours; an older panel gave 1 hour). The
// phone keeps links in open chats and in its saved copy, so it asks for fresh ones
// (files.link) a while before they run out.

// Ask for fresh links once a link has less than this left.
export const REFRESH_MARGIN = 2 * 3_600_000;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function base64url(text: string) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const ch of text.replace(/=+$/, '')) {
    const n = ALPHABET.indexOf(ch === '+' ? '-' : ch === '/' ? '_' : ch);
    if (n < 0) return null;
    value = (value << 6) | n;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((value >> bits) & 0xff);
    }
  }
  return out;
}

// When this file's link stops working (ms since 1970): the panel's expiresAt, or the expiry
// written inside the signed token of an older panel's link. Null for a link with no expiry
// (a file still on this phone).
export function linkExpiry(file?: Linked | null): number | null {
  if (!file?.url) return null;
  if (file.expiresAt) {
    const at = Date.parse(file.expiresAt);
    if (Number.isFinite(at)) return at;
  }
  const token = /[?&]t=([^&#]+)/.exec(file.url)?.[1];
  if (!token) return null;
  try {
    const body = base64url(decodeURIComponent(token).split('.')[0]);
    const expires = body && JSON.parse(body).e;
    return typeof expires === 'number' ? expires * 1000 : null;
  } catch {
    return null;
  }
}

// The link runs out within `margin` (or has already).
export function linkExpiring(file: Linked | null | undefined, now = Date.now(), margin = REFRESH_MARGIN) {
  const at = linkExpiry(file);
  return at !== null && at - now < margin;
}

// A text message's link-preview picture runs out within `margin` (or has already).
export function previewImageExpiring(m: Pick<Message, 'link'>, now = Date.now(), margin = REFRESH_MARGIN) {
  return !!m.link?.image && linkExpiring(m.link.image, now, margin);
}
