import {useWindowDimensions} from 'react-native';

// How wide a message's photo, video, file and voice note are: from the screen, not fixed,
// so a small phone or a large system font doesn't push them out of the bubble.
// - max: the widest anything inside a bubble can be (the bubble is at most 82% of its row,
//   which has 10 px each side, and has 9 px of padding each side);
// - media: photos, videos and file rows, about 62% of the screen (200–360 px), never over max;
// - voice: 260 px, wider as the system font grows (up to 1.6×), never over max.
export type BubbleSizes = {max: number; media: number; voice: number};
export function bubbleSizes(width: number, fontScale: number): BubbleSizes {
  const max = Math.max(120, Math.floor((width - 20) * 0.82 - 18));
  const media = Math.min(max, Math.max(200, Math.min(360, Math.round(width * 0.62))));
  const scale = Math.min(1.6, Math.max(1, fontScale || 1));
  const voice = Math.min(max, Math.round(260 * scale));
  return {max, media, voice};
}
// Every bubble shares one result until the screen or font size changes, so a row only
// reads it (and redraws only when it changes).
let last: {width: number; fontScale: number; sizes: BubbleSizes} | null = null;
export function useBubbleSizes(): BubbleSizes {
  const {width, fontScale} = useWindowDimensions();
  if (!last || last.width !== width || last.fontScale !== fontScale)
    last = {width, fontScale, sizes: bubbleSizes(width, fontScale)};
  return last.sizes;
}
// Times and ticks under a message stay readable but stop growing past this with a very
// large system font (the message text itself grows freely).
export const META_FONT_LIMIT = 1.4;
