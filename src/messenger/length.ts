import {t} from './i18n';

// The panel takes messages (and captions) up to Limits.body characters (10,000). The message
// box doesn't cut a long paste silently: it keeps what fits and says how much was left out.

// 12345 -> "12,345"
export const grouped = (n: number) =>
  String(Math.max(0, Math.round(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

// The text cut to max characters (as the panel counts them: UTF-16 units), never splitting an
// emoji in half, and how many characters were left out.
export function clampMessage(text: string, max: number): {text: string; cut: number} {
  if (!(max > 0) || text.length <= max) return {text, cut: 0};
  let end = max;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1; // the first half of a pair
  return {text: text.slice(0, end), cut: text.length - end};
}

export const lengthNote = (max: number, cut: number) =>
  t('length.note', {max: grouped(max), cut: grouped(cut)});
