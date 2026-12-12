import {describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import {Image, Linking, StyleSheet, Text} from 'react-native';
import {Bubble} from '../src/messenger/components/Bubble';

const ME = 'me@dm.sa';
const SARA = 'sara@dm.sa';
const conv: any = {id: 'd1', kind: 'direct', peer: SARA, role: 'member', memberCount: 2, unread: 0, createdAt: '2026-11-01T00:00:00Z'};
const people = new Map([[SARA, {user: SARA, name: 'Sara Ali'} as any]]);
const noop = () => {};
const link = (over: any = {}) => ({
  url: 'https://example.com/a',
  title: 'Example title',
  description: 'Example description',
  site: 'example.com',
  image: {url: 'https://panel.example.com/img?t=x', expiresAt: '2026-12-13T00:00:00Z'},
  ...over,
});
const msg = (over: any) => ({
  id: 'm1',
  conversationId: 'd1',
  sender: SARA,
  kind: 'text',
  body: 'look https://example.com/a',
  reactions: [],
  createdAt: '2026-12-01T09:00:00Z',
  ...over,
});
function render(m: any) {
  let r!: ReactTestRenderer;
  act(() => {
    r = create(
      <Bubble m={m} me={ME} conv={conv} people={people} first onSelect={noop} onView={noop}
        onQuote={noop} onRetry={noop} onCallBack={noop} onOriginal={noop} />,
    );
  });
  return r;
}
const texts = (r: ReactTestRenderer) => r.root.findAllByType(Text).map(t => String(t.props.children));

describe('link preview card', () => {
  it('shows site, title, description and the picture', () => {
    const r = render(msg({link: link()}));
    const all = texts(r);
    expect(all).toEqual(expect.arrayContaining(['example.com', 'Example title', 'Example description']));
    expect(r.root.findAllByType(Image).length).toBe(1);
  });

  it('has no picture when there is none, and no description line when null', () => {
    const r = render(msg({link: link({image: null, description: null})}));
    expect(r.root.findAllByType(Image).length).toBe(0);
    expect(texts(r)).not.toContain('Example description');
  });

  it('opens the address when tapped, in sent bubbles too', () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true as never);
    for (const sender of [SARA, ME]) {
      const r = render(msg({sender, link: link()}));
      const card = r.root.findAll(n => n.props.testID === (sender === ME ? 'link-card-mine' : 'link-card'))[0];
      act(() => card.props.onPress());
    }
    expect(open).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenCalledWith('https://example.com/a');
  });

  it('draws no card for a null or missing link, or a deleted message', () => {
    for (const m of [msg({link: null}), msg({}), msg({link: link(), deleted: true})]) {
      const r = render(m);
      expect(texts(r)).not.toContain('example.com');
      expect(r.root.findAllByType(Image).length).toBe(0);
    }
  });

  it('aligns an Arabic title to the right', () => {
    const r = render(msg({link: link({title: 'عنوان الصفحة', description: 'Description'})}));
    const title = r.root.findAllByType(Text).find(t => t.props.children === 'عنوان الصفحة')!;
    expect(StyleSheet.flatten(title.props.style).textAlign).toBe('right');
    const en = render(msg({link: link()}));
    const t2 = en.root.findAllByType(Text).find(t => t.props.children === 'Example title')!;
    expect(StyleSheet.flatten(t2.props.style).textAlign).toBe('left');
  });
});
