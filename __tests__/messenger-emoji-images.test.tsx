import React from 'react';
import {describe, expect, it} from '@jest/globals';
import {Image} from 'react-native';
import {
  asImage,
  emojiUrl,
  imageModeFor,
  needsImages,
  segments,
  systemEmojiVersion,
} from '../src/messenger/emojiImages';
import {emojify} from '../src/messenger/components/Emoji';

const emojiOf = (text: string) =>
  segments(text).filter(s => 'emoji' in s) as {emoji: string; file: string; version: number}[];

describe('segments', () => {
  it('splits text and emoji, keeping the text exactly as written', () => {
    const parts = segments('Hi 👍 there');
    expect(parts.map(p => p.text).join('')).toBe('Hi 👍 there');
    expect(emojiOf('Hi 👍 there')).toEqual([{text: '👍', emoji: '👍', file: '1f44d', version: 0.6}]);
  });
  it('reads joined, flag, keycap and skin-tone emoji as one each, with Twemoji file names', () => {
    expect(emojiOf('👨‍👩‍👧').map(e => e.file)).toEqual(['1f468-200d-1f469-200d-1f467']);
    expect(emojiOf('🇸🇦🇦🇪').map(e => e.file)).toEqual(['1f1f8-1f1e6', '1f1e6-1f1ea']);
    expect(emojiOf('1️⃣').map(e => e.file)).toEqual(['31-20e3']);
    expect(emojiOf('👍🏽').map(e => e.file)).toEqual(['1f44d-1f3fd']);
    expect(emojiOf('❤️‍🔥').map(e => e.file)).toEqual(['2764-fe0f-200d-1f525']);
    expect(emojiOf('❤️').map(e => e.file)).toEqual(['2764']);
    expect(emojiOf('🫂')[0].version).toBe(13);
  });
  it('leaves text-style characters, digits and Arabic alone', () => {
    expect(emojiOf('© 2026 ™ ❤ 123 #1 مرحبا')).toEqual([]);
    expect(emojiOf('©️').map(e => e.file)).toEqual(['a9']);
  });
  it('a joined sequence written without FE0F still finds its picture', () => {
    expect(emojiOf('❤‍🔥').map(e => e.file)).toEqual(['2764-fe0f-200d-1f525']);
  });
});

describe('which phones get pictures', () => {
  it('knows the emoji version of each Android and iOS release', () => {
    expect(systemEmojiVersion('android', 27)).toBe(5);
    expect(systemEmojiVersion('android', 29)).toBe(12);
    expect(systemEmojiVersion('android', 30)).toBe(13);
    expect(systemEmojiVersion('android', 34)).toBe(15);
    expect(systemEmojiVersion('ios', '18.2')).toBe(15.1);
    expect(systemEmojiVersion('ios', '26.4')).toBe(17);
  });
  it('Android 10 and older: every emoji; newer: only emoji newer than the system font', () => {
    expect(imageModeFor('android', 29).all).toBe(true);
    expect(imageModeFor('android', 30).all).toBe(false);
    expect(asImage(0.6, imageModeFor('android', 29))).toBe(true);
    expect(asImage(13, imageModeFor('android', 30))).toBe(false);
    expect(asImage(14, imageModeFor('android', 30))).toBe(true);
    expect(imageModeFor('ios', '18.2').all).toBe(false);
  });
  it('needsImages is false for plain text and on phones that draw everything', () => {
    const old = imageModeFor('android', 27);
    expect(needsImages('hello', old)).toBe(false);
    expect(needsImages('hi 👍', old)).toBe(true);
    expect(needsImages('hi 🫂', imageModeFor('ios', '26.4'))).toBe(false);
  });
});

describe('emojify', () => {
  it('returns the plain string when nothing needs a picture', () => {
    expect(emojify('hi 👍', 15, imageModeFor('ios', '26.4'))).toBe('hi 👍');
  });
  it('puts a picture, the size of the text, where needed', () => {
    const out = emojify('hi 👍!', 20, imageModeFor('android', 27)) as React.ReactElement[];
    expect(Array.isArray(out)).toBe(true);
    const img = (out as any[]).find(x => typeof x === 'object') as React.ReactElement<any>;
    expect(img.type).toBe(Image);
    expect(img.props.source.uri).toBe(emojiUrl('1f44d'));
    expect(img.props.source.uri).toBe('https://panel.durar.ai/emoji/72/1f44d.png');
    expect(img.props.style).toEqual({width: 23, height: 23});
    expect((out as any[]).filter(x => typeof x === 'string')).toEqual(['hi ', '!']);
  });
});
