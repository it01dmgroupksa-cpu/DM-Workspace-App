import {describe, expect, it} from '@jest/globals';
import {
  RECENT_MAX,
  addRecent,
  emojiOf,
  loadRecent,
  reactionList,
  saveRecent,
  searchEmoji,
} from '../src/messenger/emoji';
import {EMOJI_DATA} from '../src/messenger/emojiData';

describe('the emoji list', () => {
  it('has every category, each emoji once, without skin-tone copies', () => {
    const all = Object.keys(EMOJI_DATA).flatMap(emojiOf);
    expect(Object.keys(EMOJI_DATA)).toEqual([
      'people',
      'nature',
      'food',
      'activities',
      'travel',
      'objects',
      'symbols',
      'flags',
    ]);
    expect(all.length).toBeGreaterThan(1500);
    expect(new Set(all.map(e => e.char)).size).toBe(all.length);
    expect(all.every(e => e.char && e.name)).toBe(true);
    expect(all.some(e => /[\u{1F3FB}-\u{1F3FF}]/u.test(e.char))).toBe(false);
    expect(emojiOf('people')[0]).toEqual({char: '😀', name: 'grinning face'});
  });

  it('finds emoji by name, best matches first', () => {
    expect(searchEmoji('thumbs')[0].char).toBe('👍');
    expect(searchEmoji('saudi').map(e => e.char)).toEqual(['🇸🇦']);
    expect(searchEmoji('heart')[0].name.startsWith('heart')).toBe(true);
    expect(searchEmoji('  ')).toEqual([]);
    expect(searchEmoji('zzzz')).toEqual([]);
  });
});

describe('recently used emoji', () => {
  it('puts the latest first, once, and keeps a short list', () => {
    expect(addRecent(['😂', '👍'], '👍')).toEqual(['👍', '😂']);
    expect(addRecent([], '🔥')).toEqual(['🔥']);
    const many = Array.from({length: RECENT_MAX}, (_, i) => String(i));
    expect(addRecent(many, 'x')).toHaveLength(RECENT_MAX);
    expect(addRecent(many, 'x')[0]).toBe('x');
  });

  it('are kept per employee', async () => {
    await saveRecent('sara@dm', ['🔥', '👍']);
    expect(await loadRecent('sara@dm')).toEqual(['🔥', '👍']);
    expect(await loadRecent('omar@dm')).toEqual([]);
  });
});

describe('who reacted', () => {
  it('lists me first and counts each emoji, the most chosen first', () => {
    const {people, emojis} = reactionList(
      [
        {user: 'a', emoji: '❤️'},
        {user: 'me', emoji: '👍'},
        {user: 'b', emoji: '👍'},
        {user: 'c', emoji: '😂'},
      ],
      'me',
    );
    expect(people.map(r => r.user)).toEqual(['me', 'a', 'b', 'c']);
    expect(emojis).toEqual([
      {emoji: '👍', count: 2},
      {emoji: '❤️', count: 1},
      {emoji: '😂', count: 1},
    ]);
  });
});
