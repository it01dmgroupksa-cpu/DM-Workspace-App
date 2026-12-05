import {beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create} from 'react-test-renderer';
import {Text, TextInput} from 'react-native';
import {SafeAreaProvider} from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {clampMessage, grouped, lengthNote} from '../src/messenger/length';
import {captionOf, captionsForSend, withCaption} from '../src/messenger/photo/files';
import {
  clipDecision,
  fingerprint,
  loadDismissal,
  needsFingerprint,
  saveDismissal,
} from '../src/messenger/clipPhoto';
import {PhotoReview} from '../src/messenger/photo/PhotoReview';

describe('long messages', () => {
  it('keeps what fits and says how much was cut, instead of cutting silently', () => {
    expect(clampMessage('hello', 10000)).toEqual({text: 'hello', cut: 0});
    const long = 'a'.repeat(11234);
    const kept = clampMessage(long, 10000);
    expect(kept.text).toHaveLength(10000);
    expect(kept.cut).toBe(1234);
    expect(lengthNote(10000, kept.cut)).toBe('Messages can be up to 10,000 characters — 1,234 cut');
    expect(grouped(1234567)).toBe('1,234,567');
  });

  it('never splits an emoji in half', () => {
    const text = 'ab😀c'; // 😀 is two UTF-16 units at 2 and 3
    expect(clampMessage(text, 3)).toEqual({text: 'ab', cut: 3});
    expect(clampMessage(text, 4)).toEqual({text: 'ab😀', cut: 1});
  });
});

describe('a caption for each photo', () => {
  const files = [
    {uri: 'file:///a.jpg', name: 'a.jpg', mime: 'image/jpeg', size: 1},
    {uri: 'file:///b.jpg', name: 'b.jpg', mime: 'image/jpeg', size: 1},
    {uri: 'file:///c.mp4', name: 'c.mp4', mime: 'video/mp4', size: 1},
  ];

  it('the caption follows the photo it was written for and is trimmed to send', () => {
    let items = withCaption(files, 0, ' First ');
    items = withCaption(items, 2, 'the video');
    expect(items.map(f => f.caption)).toEqual([' First ', undefined, 'the video']);
    expect(captionsForSend(items).map(f => f.caption)).toEqual(['First', '', 'the video']);
  });

  it('each file goes with its own caption; a batch caption goes with the first only', () => {
    const sent = captionsForSend(withCaption(files, 1, 'second'));
    expect(sent.map((f, i) => captionOf(f, i, 'ignored').caption)).toEqual(['', 'second', '']);
    expect(captionOf(sent[1], 1).file).not.toHaveProperty('caption');
    // A voice note or documents (no per-file captions): the batch caption goes with the first.
    expect(files.map((f, i) => captionOf(f, i, 'for all').caption)).toEqual(['for all', '', '']);
  });

  it('in the preview, switching photos switches the caption, and Send gives each its own', async () => {
    const onSend = jest.fn();
    let view!: ReturnType<typeof create>;
    await act(async () => {
      view = create(
        <SafeAreaProvider initialMetrics={{frame: {x: 0, y: 0, width: 390, height: 800}, insets: {top: 0, left: 0, right: 0, bottom: 0}}}>
          <PhotoReview files={files.slice(0, 2)} onSend={onSend} onCancel={jest.fn()} maxLength={20} />
        </SafeAreaProvider>,
      );
    });
    const caption = () => view.root.findByType(TextInput);
    await act(async () => caption().props.onChangeText('Kitchen'));
    // The second photo's thumbnail.
    const thumb = (n: number) =>
      view.root.find(p => typeof p.props.onPress === 'function' && String(p.props.accessibilityLabel || '').startsWith(`Item ${n}`));
    await act(async () => thumb(2).props.onPress());
    expect(caption().props.value).toBe('');
    // Too long: kept to the limit, with the note.
    await act(async () => caption().props.onChangeText('Living room, from the door'));
    expect(caption().props.value).toBe('Living room, from th');
    const texts = view.root.findAllByType(Text).map(t => [].concat(t.props.children).join(''));
    expect(texts).toContain('Messages can be up to 20 characters — 6 cut');
    expect(thumb(1).props.accessibilityLabel).toBe('Item 1, has a caption');
    await act(async () => thumb(1).props.onPress());
    expect(caption().props.value).toBe('Kitchen');
    const send = view.root.find(n => n.props.accessibilityLabel === 'Send' && typeof n.props.onPress === 'function');
    await act(async () => send.props.onPress());
    expect(onSend).toHaveBeenCalledTimes(1);
    expect((onSend.mock.calls[0][0] as any[]).map(f => [f.name, f.caption])).toEqual([
      ['a.jpg', 'Kitchen'],
      ['b.jpg', 'Living room, from th'],
    ]);
  }, 30000);
});

describe('closing the Paste photo chip', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
  });

  it('a fingerprint tells pictures apart and is quick for big ones', () => {
    const big = 'A'.repeat(3_000_000);
    expect(fingerprint(big)).toBe(fingerprint('A'.repeat(3_000_000)));
    expect(fingerprint(big)).not.toBe(fingerprint('A'.repeat(2_999_999) + 'B'));
    expect(fingerprint('abc')).not.toBe(fingerprint('abd'));
  });

  it('stays away for the same picture and comes back for a new one', () => {
    const closed = {at: 1, fp: fingerprint('photo-1')};
    expect(clipDecision(true, null)).toEqual({show: true, forget: false});
    expect(clipDecision(true, closed, fingerprint('photo-1'))).toEqual({show: false, forget: false});
    expect(clipDecision(true, closed, fingerprint('photo-2'))).toEqual({show: true, forget: true});
    // iPhone: nothing read, the closed chip stays closed.
    expect(clipDecision(true, {at: 1})).toEqual({show: false, forget: false});
    // The clipboard has no picture any more: forget it, so the next picture shows the chip.
    expect(clipDecision(false, closed)).toEqual({show: false, forget: true});
    expect(needsFingerprint(closed, 'android')).toBe(true);
    expect(needsFingerprint(closed, 'ios')).toBe(false);
    expect(needsFingerprint({at: 1}, 'android')).toBe(false);
  });

  it('the dismissal is kept on the phone across restarts', async () => {
    expect(await loadDismissal()).toBeNull();
    await saveDismissal({at: 5, fp: 'abc:1'});
    expect(await loadDismissal()).toEqual({at: 5, fp: 'abc:1'});
    await saveDismissal(null);
    expect(await loadDismissal()).toBeNull();
    await AsyncStorage.setItem('messenger.clipPhotoDismissed', 'not json');
    expect(await loadDismissal()).toBeNull();
  });
});
