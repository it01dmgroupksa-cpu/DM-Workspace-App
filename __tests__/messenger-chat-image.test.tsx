import {describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create} from 'react-test-renderer';
import {Image} from 'react-native';

jest.mock('../src/messenger/api', () => ({
  relay: jest.fn(),
  uploadFile: jest.fn(),
  cancelRemoteUpload: jest.fn(),
  withStatus: (message: string, status: number) => Object.assign(new Error(message), {status}),
}));
import {ChatImage, mediaLength} from '../src/messenger/components/ChatImage';

const URL = 'https://panel.example.com/api/messenger/v1/files/f1?t=abc';
const m = {
  id: 'm1',
  conversationId: 'g1',
  sender: 'omar@dm.sa',
  kind: 'image',
  body: '',
  createdAt: '2026-11-05T10:00:00.000Z',
  reactions: [],
  file: {id: 'f1', name: 'a.jpg', size: 9, url: URL},
} as const;
const retries = (view: ReturnType<typeof create>) =>
  view.root.findAll(n => n.props.accessibilityLabel === 'Retry' && typeof n.props.onPress === 'function');
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe('a photo in a chat', () => {
  it('tries once more by itself when it fails, then offers Tap to retry instead of staying grey', async () => {
    let view!: ReturnType<typeof create>;
    await act(async () => {
      view = create(<ChatImage m={m as never} pick={f => f.url} style={{width: 100}} />);
    });
    const image = () => view.root.findByType(Image);
    expect(image().props.source.uri).toBe(URL);
    await act(async () => {
      image().props.onError();
      await flush();
    });
    expect(image().props.source.uri).toBe(`${URL}&retry=1`);
    expect(retries(view)).toHaveLength(0);
    await act(async () => {
      image().props.onError();
      await flush();
    });
    const retry = retries(view)[0];
    expect(retry).toBeTruthy();
    await act(async () => {
      retry.props.onPress();
      await flush();
    });
    expect(image().props.source.uri).toBe(`${URL}&retry=2`);
    expect(retries(view)).toHaveLength(0);
  });

  it('shows a length as a clock', () => {
    expect(mediaLength(7.4)).toBe('0:07');
    expect(mediaLength(205)).toBe('3:25');
    expect(mediaLength(3723)).toBe('1:02:03');
    expect(mediaLength(0.2)).toBe('0:01');
    expect(mediaLength(undefined)).toBe('');
  });
});
