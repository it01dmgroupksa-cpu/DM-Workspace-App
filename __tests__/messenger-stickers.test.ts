import {describe, expect, it, jest} from '@jest/globals';

jest.mock('expo-asset', () => ({Asset: {fromModule: jest.fn()}}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => {}),
}));
jest.mock('react-native-blob-util', () => ({fs: {dirs: {DocumentDir: '/docs'}}}));

import {
  MAX_RECENT,
  companyId,
  createStickerLibrary,
  receivedId,
  withFavourite,
  withoutSticker,
  withRecent,
  type StickerData,
} from '../src/messenger/stickers/library';
import {PACK} from '../src/messenger/stickers/pack';
import {preview} from '../src/messenger/format';
import type {Conversation} from '../src/messenger/types';

const empty: StickerData = {saved: [], favourites: [], recent: []};

describe('Messenger stickers', () => {
  it('a sent sticker goes to the front of Recent, once, and Recent keeps the last 30', () => {
    let d = withRecent(withRecent(withRecent(empty, 'a'), 'b'), 'a');
    expect(d.recent).toEqual(['a', 'b']);
    for (let i = 0; i < 40; i++) d = withRecent(d, 's' + i);
    expect(d.recent).toHaveLength(MAX_RECENT);
    expect(d.recent[0]).toBe('s39');
  });

  it('starring puts a sticker first in Favourites; un-starring removes it', () => {
    let d = withFavourite(withFavourite(empty, 'a', true), 'b', true);
    expect(d.favourites).toEqual(['b', 'a']);
    d = withFavourite(d, 'a', false);
    expect(d.favourites).toEqual(['b']);
  });

  it('deleting a sticker takes it out of My stickers, Favourites and Recent', () => {
    const d: StickerData = {
      saved: [{id: 'mine:1', path: '/x.webp', source: 'mine', addedAt: ''}],
      favourites: ['mine:1', 'noto:1f44d'],
      recent: ['mine:1'],
    };
    expect(withoutSticker(d, 'mine:1')).toEqual({saved: [], favourites: ['noto:1f44d'], recent: []});
  });

  it('company stickers come from the panel, first tab, sendable, starrable but not deletable', () => {
    const set = [{id: 'u1', name: 'Thanks', url: 'https://panel/s/u1'}];
    const lib = createStickerLibrary('me@x', () => {}, () => set);
    expect(lib.list('company')).toEqual([
      {id: companyId('u1'), source: 'company', uri: 'https://panel/s/u1', emoji: 'Thanks'},
    ]);
    lib.setFavourite(companyId('u1'), true);
    expect(lib.list('favourites').map(s => s.id)).toEqual(['company:u1']);
    // Taken out of the set on the panel: it disappears from Favourites and Recent too.
    set.length = 0;
    expect(lib.list('favourites')).toEqual([]);
    expect(lib.byId(companyId('u1'))).toBeNull();
  });

  it('a received sticker is kept under its panel file id', () => {
    expect(receivedId('abc')).toBe('file:abc');
  });

  it('the built-in pack has 30 stickers with unique ids and their emoji', () => {
    expect(PACK).toHaveLength(30);
    expect(new Set(PACK.map(p => p.id)).size).toBe(30);
    expect(PACK.find(p => p.id === 'noto:1f44d')?.emoji).toBe('\u{1f44d}');
  });

  it('the chat list says Sticker, not Photo', () => {
    const c = {
      id: 'c1',
      kind: 'direct',
      last: {id: 'm1', sender: 'me@x', kind: 'image', sticker: true, at: '2026-12-03T10:00:00Z'},
    } as Conversation;
    expect(preview(c, 'me@x', new Map())).toBe('\u{1f5bc}\u{fe0f} Sticker');
  });
});
