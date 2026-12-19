import {useSyncExternalStore} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

// The size of the text in chats (Settings › Text size): small, normal or large, kept on the
// phone. It scales the message text in the bubbles and the text typed in the composer; the
// rest of Messenger follows the phone's own font size as before. Read once at start (a moment
// after, before anyone opens a chat); a change shows at once on every screen that uses it.

export type TextSize = 'small' | 'normal' | 'large';
export const TEXT_SIZES: TextSize[] = ['small', 'normal', 'large'];
export const TEXT_SCALE: Record<TextSize, number> = {small: 0.88, normal: 1, large: 1.18};
const KEY = 'dm.messenger.textSize';
const isSize = (v: unknown): v is TextSize => v === 'small' || v === 'normal' || v === 'large';

let size: TextSize = 'normal';
const listeners = new Set<() => void>();
const tell = () => listeners.forEach(fn => fn());

// What the phone saved; until it answers, normal. A choice made meanwhile wins.
let chosen = false;
export const textSizeReady: Promise<TextSize> = AsyncStorage.getItem(KEY)
  .then(saved => {
    if (!chosen && isSize(saved) && saved !== size) {
      size = saved;
      tell();
    }
    return size;
  })
  .catch(() => size);

export const textSize = () => size;
export async function setTextSize(next: TextSize) {
  if (!isSize(next)) return;
  chosen = true;
  if (next !== size) {
    size = next;
    tell();
  }
  await AsyncStorage.setItem(KEY, next).catch(() => {});
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
// The chosen size, redrawing the component when it changes.
export const useTextSize = () => useSyncExternalStore(subscribe, textSize, textSize);
// A font size (or line height) at the chosen text size, to a tenth of a point.
export const scaled = (points: number, at: TextSize = size) =>
  Math.round(points * TEXT_SCALE[at] * 10) / 10;
