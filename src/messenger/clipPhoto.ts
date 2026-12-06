import AsyncStorage from '@react-native-async-storage/async-storage';

// The "Paste photo" chip above the message box: once closed (or used) it stays away for that
// copied picture, even after the app is closed and opened again, and comes back for a new one.
//
// Telling one copied picture from another means reading it, and phones notice that: iOS asks
// "Allow Paste?" every time an app reads the clipboard by itself, while Android shows a short
// "pasted from your clipboard" note once per copied item. So:
// - Android: the dismissal keeps a fingerprint of the picture; a different picture brings the
//   chip back (read only while a dismissal is kept, and only until a new picture is found).
// - iPhone: nothing is read until Paste photo is tapped. The dismissal lasts until the app sees
//   the clipboard change (a copy while the app is open) or the clipboard holds no picture.

const KEY = 'messenger.clipPhotoDismissed';
// How the picture is read, both to paste it and to fingerprint it (same bytes both ways).
export const CLIP_IMAGE = {format: 'jpeg', jpegQuality: 0.9} as const;

export type Dismissal = {at: number; fp?: string};

// FNV-1a over the length and an even sample of the picture's base64 (all of it when small):
// quick even for a large photo, and a different picture changes it.
export function fingerprint(data: string): string {
  let h = 0x811c9dc5;
  const mix = (code: number) => {
    h ^= code;
    h = Math.imul(h, 0x01000193) >>> 0;
  };
  const text = String(data || '');
  for (const ch of String(text.length)) mix(ch.charCodeAt(0));
  const SAMPLE = 16384;
  if (text.length <= SAMPLE) for (let i = 0; i < text.length; i++) mix(text.charCodeAt(i));
  else {
    const step = text.length / SAMPLE;
    for (let i = 0; i < SAMPLE; i++) mix(text.charCodeAt(Math.floor(i * step)));
    for (let i = Math.max(0, text.length - 2048); i < text.length; i++) mix(text.charCodeAt(i));
  }
  return h.toString(16).padStart(8, '0') + ':' + text.length.toString(36);
}

// Whether the chip shows, and whether the kept dismissal no longer applies (forget it).
// fp is the current picture's fingerprint, when it was read.
export function clipDecision(
  hasImage: boolean,
  dismissed: Dismissal | null,
  fp?: string | null,
): {show: boolean; forget: boolean} {
  if (!hasImage) return {show: false, forget: !!dismissed};
  if (!dismissed) return {show: true, forget: false};
  if (dismissed.fp && fp && fp !== dismissed.fp) return {show: true, forget: true};
  return {show: false, forget: false};
}

// Reading the picture to compare is only worth it (and only done) on Android, and only when
// the dismissal has a fingerprint to compare with.
export const needsFingerprint = (dismissed: Dismissal | null, os: string) =>
  os === 'android' && !!dismissed?.fp;

export async function loadDismissal(): Promise<Dismissal | null> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const d = raw ? JSON.parse(raw) : null;
    return d && typeof d.at === 'number' ? {at: d.at, ...(typeof d.fp === 'string' ? {fp: d.fp} : {})} : null;
  } catch {
    return null;
  }
}
export async function saveDismissal(d: Dismissal | null) {
  try {
    if (d) await AsyncStorage.setItem(KEY, JSON.stringify(d));
    else await AsyncStorage.removeItem(KEY);
  } catch {
    /* not kept: the chip may show again after a restart */
  }
}
