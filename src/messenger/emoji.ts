import AsyncStorage from '@react-native-async-storage/async-storage';
import {EMOJI_DATA} from './emojiData';

// The emoji picker's list, its search, the emoji used lately (kept on this phone per
// employee), and the reactions under a message grouped for "who reacted".

export type Emoji = {char: string; name: string};

const parsed = new Map<string, Emoji[]>();
// One category's emoji, read from the bundled list the first time it's needed.
export function emojiOf(category: string): Emoji[] {
  let list = parsed.get(category);
  if (!list) {
    list = (EMOJI_DATA[category] || '').split('\n').map(line => {
      const space = line.indexOf(' ');
      return {char: line.slice(0, space), name: line.slice(space + 1)};
    });
    parsed.set(category, list);
  }
  return list;
}

// Emoji whose name matches what was typed: a name starting with it first, then one with
// a word starting with it, then one containing it ("hea" finds hearts before "head").
export function searchEmoji(query: string, limit = 120): Emoji[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const starts: Emoji[] = [];
  const words: Emoji[] = [];
  const contains: Emoji[] = [];
  for (const category of Object.keys(EMOJI_DATA))
    for (const e of emojiOf(category)) {
      if (e.name.startsWith(q)) starts.push(e);
      else if (e.name.includes(' ' + q) || e.name.includes('-' + q)) words.push(e);
      else if (e.name.includes(q)) contains.push(e);
    }
  return [...starts, ...words, ...contains].slice(0, limit);
}

export const RECENT_MAX = 24;
// The emoji just used goes first; each emoji is listed once.
export const addRecent = (list: string[], emoji: string) =>
  [emoji, ...list.filter(e => e !== emoji)].slice(0, RECENT_MAX);

const recentKey = (me: string) => `messenger.emoji.recent.${me}`;
export async function loadRecent(me: string): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(recentKey(me));
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list)
      ? list.filter(e => typeof e === 'string').slice(0, RECENT_MAX)
      : [];
  } catch {
    return [];
  }
}
export function saveRecent(me: string, list: string[]) {
  return AsyncStorage.setItem(recentKey(me), JSON.stringify(list)).catch(() => {});
}

// "Who reacted": me first, then the others as they reacted; and each emoji with how many
// chose it, the most chosen first.
export function reactionList<T extends {user: string; emoji: string}>(
  reactions: T[],
  me: string,
) {
  const people = [
    ...reactions.filter(r => r.user === me),
    ...reactions.filter(r => r.user !== me),
  ];
  const counts = new Map<string, number>();
  for (const r of reactions) counts.set(r.emoji, (counts.get(r.emoji) || 0) + 1);
  const emojis = [...counts]
    .map(([emoji, count]) => ({emoji, count}))
    .sort((a, b) => b.count - a.count);
  return {people, emojis};
}
