import {describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import {StyleSheet, Text, View} from 'react-native';

// A large system font on a small phone: photos, files and voice notes take their width from
// the screen and stay inside the bubble; the message text grows freely (and wraps), only the
// time under it stops growing.

let mockWindow = {width: 360, height: 780, scale: 3, fontScale: 2};
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => mockWindow,
}));

import {Bubble} from '../src/messenger/components/Bubble';
import {bubbleSizes} from '../src/messenger/components/bubbleSizes';

const ME = 'me@dm.sa';
const SARA = 'sara@dm.sa';
const conv: any = {id: 'd1', kind: 'direct', peer: SARA, role: 'member', memberCount: 2, unread: 0, createdAt: '2026-11-01T00:00:00Z'};
const people = new Map([[SARA, {user: SARA, name: 'Sara Ali'} as any]]);
const noop = () => {};
const msg = (over: any) => ({
  id: 'm1',
  conversationId: 'd1',
  sender: SARA,
  kind: 'text',
  body: '',
  reactions: [],
  createdAt: '2026-12-01T09:00:00Z',
  ...over,
});
function render(m: any) {
  let r!: ReactTestRenderer;
  act(() => {
    r = create(
      <Bubble
        m={m}
        me={ME}
        conv={conv}
        people={people}
        first
        onSelect={noop}
        onView={noop}
        onQuote={noop}
        onRetry={noop}
        onCallBack={noop}
        onOriginal={noop}
      />,
    );
  });
  return r;
}
const widths = (r: ReactTestRenderer) =>
  r.root
    .findAll(n => typeof n.type !== 'string' && n.type === View)
    .map(n => StyleSheet.flatten(n.props.style)?.width)
    .filter((w): w is number => typeof w === 'number');

describe('bubbles with a large system font', () => {
  for (const fontScale of [1.5, 2]) {
    it(`fit a 360 px screen at font size ×${fontScale}`, () => {
      mockWindow = {width: 360, height: 780, scale: 3, fontScale};
      const {media, voice, max} = bubbleSizes(360, fontScale);
      expect(max).toBeLessThan(360 * 0.78);

      const text = render(msg({body: 'A long message that has to wrap over several lines '.repeat(4)}));
      const texts = text.root.findAllByType(Text);
      const body = texts.find(t => String(t.props.children).includes('long message'));
      // The message text: no line limit and no cap on its size.
      expect(body).toBeTruthy();
      expect(body?.props.numberOfLines).toBeUndefined();
      expect(body?.props.maxFontSizeMultiplier).toBeUndefined();
      // The time: capped.
      const stamp = texts.find(t => /\d{1,2}:\d{2}/.test(String(t.props.children)));
      expect(stamp).toBeTruthy();
      expect(stamp?.props.maxFontSizeMultiplier).toBeGreaterThan(1);

      const file = render(msg({id: 'f1', kind: 'file', file: {name: 'report.xlsx', size: 1000, mime: 'application/vnd.ms-excel', url: 'https://x/f'}}));
      expect(widths(file)).toContain(media);
      expect(Math.max(...widths(file))).toBeLessThanOrEqual(max);

      const note = render(msg({id: 'v1', kind: 'voice', file: {name: 'voice.m4a', size: 1000, mime: 'audio/mp4', url: 'https://x/v', duration: 4}}));
      expect(widths(note)).toContain(voice);
      expect(voice).toBeLessThanOrEqual(max);
      act(() => {
        text.unmount();
        file.unmount();
        note.unmount();
      });
    });
  }
});
