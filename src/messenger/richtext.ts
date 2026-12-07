// How a message's text is shown: WhatsApp's *bold*, _italic_, ~strike~, `monospace` and
// ```code blocks```, together with the links, emails, phone numbers and @mentions found by
// `pieces`, and which way the text reads (Arabic right to left).
import {pieces, type Piece} from './mentions';

export type Run = {
  text: string;
  // 'code' is a ``` block, shown as it was typed.
  kind: Piece['kind'] | 'code';
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  mono?: boolean;
};

const MARKS: Record<string, number> = {'*': 1, _: 2, '~': 4, '`': 8};
const WORD = /[\p{L}\p{N}\p{M}]/u;
const SPACE = /\s/;

// WhatsApp's rules: a mark opens at the start of a word (after a space, punctuation or
// the start), with no space after it; it closes on the same line, with no space before
// it, where the word ends. So 2*3*4, snake_case and "* not *" stay as typed. A doubled
// mark is never half of one: 2**3**4 stays as typed too (**bold** is handled below).
function opens(text: string, i: number, to: number) {
  const next = text[i + 1];
  return (
    i + 1 < to &&
    !SPACE.test(next) &&
    next !== text[i] &&
    (i === 0 || (!WORD.test(text[i - 1]) && text[i - 1] !== text[i]))
  );
}
function closing(text: string, i: number, to: number, locked: boolean[]) {
  for (let j = i + 2; j < to; j++) {
    if (text[j] === '\n') return -1;
    if (
      text[j] === text[i] &&
      !locked[j] &&
      !SPACE.test(text[j - 1]) &&
      text[j + 1] !== text[i] &&
      (j + 1 >= text.length || !WORD.test(text[j + 1]))
    )
      return j;
  }
  return -1;
}
// Markdown's **bold** (text pasted from ChatGPT, Word or Teams), by the same rules with two
// stars: it opens at the start of a word and closes where a word ends, on the same line.
function opensDouble(text: string, i: number, to: number, locked: boolean[]) {
  return (
    text[i] === '*' &&
    text[i + 1] === '*' &&
    !locked[i] &&
    !locked[i + 1] &&
    i + 2 < to &&
    !SPACE.test(text[i + 2]) &&
    text[i + 2] !== '*' &&
    (i === 0 || (!WORD.test(text[i - 1]) && text[i - 1] !== '*'))
  );
}
function closingDouble(text: string, i: number, to: number, locked: boolean[]) {
  for (let j = i + 3; j + 1 < to; j++) {
    if (text[j] === '\n') return -1;
    if (
      text[j] === '*' &&
      text[j + 1] === '*' &&
      !locked[j] &&
      !locked[j + 1] &&
      !SPACE.test(text[j - 1]) &&
      text[j - 1] !== '*' &&
      (j + 2 >= text.length ||
        (!WORD.test(text[j + 2]) && text[j + 2] !== '*'))
    )
      return j;
  }
  return -1;
}
// Marks the styled characters between `from` and `to`, and hides the marks themselves.
// Marks inside a link, number or mention (`locked`) are part of it, not formatting.
function mark(
  text: string,
  from: number,
  to: number,
  locked: boolean[],
  flags: number[],
  hidden: boolean[],
) {
  let i = from;
  while (i < to) {
    if (opensDouble(text, i, to, locked)) {
      const j = closingDouble(text, i, to, locked);
      if (j > 0) {
        hidden[i] = hidden[i + 1] = hidden[j] = hidden[j + 1] = true;
        for (let k = i + 2; k < j; k++) flags[k] |= MARKS['*'];
        mark(text, i + 2, j, locked, flags, hidden);
        i = j + 2;
        continue;
      }
    }
    const bit = MARKS[text[i]];
    if (bit && !locked[i] && opens(text, i, to)) {
      const j = closing(text, i, to, locked);
      if (j > 0) {
        hidden[i] = hidden[j] = true;
        for (let k = i + 1; k < j; k++) flags[k] |= bit;
        // `monospace` is shown as typed, marks and all.
        if (bit !== MARKS['`']) mark(text, i + 1, j, locked, flags, hidden);
        i = j + 1;
        continue;
      }
    }
    i++;
  }
}

function formatted(text: string, names: string[], out: Run[]) {
  const parts = pieces(text, names);
  const owner: number[] = [];
  const locked: boolean[] = [];
  parts.forEach((part, index) => {
    for (let k = 0; k < part.text.length; k++) {
      owner.push(index);
      locked.push(part.kind !== 'text');
    }
  });
  const flags = new Array<number>(text.length).fill(0);
  const hidden = new Array<boolean>(text.length).fill(false);
  mark(text, 0, text.length, locked, flags, hidden);
  // Characters of the same piece with the same styles make one run.
  let lastKey = -1;
  for (let k = 0; k < text.length; k++) {
    if (hidden[k]) continue;
    const key = owner[k] * 16 + flags[k];
    if (key === lastKey) {
      out[out.length - 1].text += text[k];
      continue;
    }
    lastKey = key;
    const run: Run = {text: text[k], kind: parts[owner[k]].kind};
    if (flags[k] & 1) run.bold = true;
    if (flags[k] & 2) run.italic = true;
    if (flags[k] & 4) run.strike = true;
    if (flags[k] & 8) run.mono = true;
    out.push(run);
  }
}

// Splits a message into runs to show. `names` are the mentioned names, as for `pieces`.
export function rich(text: string, names: string[]): Run[] {
  const out: Run[] = [];
  let last = 0;
  for (const block of text.matchAll(/```([\s\S]*?)```/g)) {
    // The line breaks just inside the marks are only there to set the code apart.
    const code = block[1].replace(/^\n/, '').replace(/\n$/, '');
    if (!code.trim()) continue;
    const start = block.index ?? 0;
    if (start > last) formatted(text.slice(last, start), names, out);
    out.push({text: code, kind: 'code'});
    last = start + block[0].length;
  }
  if (last < text.length) formatted(text.slice(last), names, out);
  return out;
}

// Hebrew, Arabic (with Persian and Urdu letters), Syriac and Thaana, and Arabic
// presentation forms.
const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
const LETTER = /\p{L}/u;
function firstLetter(text: string) {
  for (const ch of text) if (LETTER.test(ch)) return ch;
  return null;
}
// Whether text reads right to left: its first letter decides, as on WhatsApp. Digits,
// emoji and punctuation don't count.
export const isRtl = (text?: string | null) =>
  RTL.test(firstLetter(text || '') || '');
// The same for a message's runs, looking past @names, links, emails and code first:
// "@Sara Ali تم الإرسال" is an Arabic message.
export function runsRtl(runs: Run[]) {
  const letter =
    firstLetter(runs.filter(r => r.kind === 'text').map(r => r.text).join('')) ||
    firstLetter(runs.map(r => r.text).join(''));
  return !!letter && RTL.test(letter);
}
