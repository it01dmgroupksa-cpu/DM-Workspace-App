import {beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import {Alert, Text, TextInput} from 'react-native';

// Irfan's sample board card: the board picture, the details, Prepared (one tap) and Reject (asks first, optional
// reason). Decided cards fold to a line. The card never changes by itself: the panel republishes it.

const mockErpCall = jest.fn<(...args: any[]) => Promise<any>>();
jest.mock('../src/messenger/session', () => ({currentSession: () => ({sid: 's1', user: 'irfanali@dm.sa'}), erpCall: (...a: any[]) => mockErpCall(...a)}));
jest.mock('../src/messenger/errorLog', () => ({logError: jest.fn()}));
jest.mock('../src/messenger/components/ChatImage', () => ({ChatImage: () => null}));
jest.mock('../src/twoFactor', () => ({deviceLang: () => 'en'}));

import {SampleBoardCard} from '../src/messenger/components/SampleBoardCard';
import type {Message} from '../src/messenger/types';

const card = (approval: Record<string, unknown>, id = 'm1'): Message =>
  ({
    id, conversationId: 'c1', sender: 'durar-assistant', kind: 'image', body: 'card', createdAt: '2026-12-20T12:00:00.000Z',
    file: {id: 'f1', name: 'board.png', mime: 'image/png', size: 1000, url: 'https://panel/f1', width: 1920, height: 1300},
    approval: {
      doctype: 'Sample Board Order', name: 'SBO-2026-00001', state: 'Requested', modified: '2026-12-20 15:00:01', customer: 'CUST-1',
      customerName: 'ACME Contracting', project: '', size: 'Medium', note: 'Corner pieces',
      items: [{code: 'I1', name: 'Tile 1'}, {code: 'I2', name: 'Tile 2'}],
      owner: {user: 'sales011@dm.sa', name: 'Ahmed Hussain'}, decidedBy: null, decidedOn: null, reason: null, image: '/private/files/b.png',
      ...approval,
    },
  }) as unknown as Message;

const texts = (r: ReactTestRenderer) => r.root.findAllByType(Text).map(t => [t.props.children].flat().join(''));
const press = async (r: ReactTestRenderer, label: string) => {
  await act(async () => {
    r.root.find(n => typeof n.props.onPress === 'function' && n.props.accessibilityLabel === label).props.onPress();
  });
};
const render = (m: Message) => {
  let r!: ReactTestRenderer;
  act(() => {
    r = create(<SampleBoardCard m={m} onView={() => {}} />);
  });
  return r;
};

beforeEach(() => {
  mockErpCall.mockReset().mockResolvedValue({message: {status: 'x', already: false}});
});

describe('sample board card', () => {
  it('a waiting card shows the details and both buttons', () => {
    const all = texts(render(card({})));
    expect(all).toContain('Sample board');
    expect(all).toContain('Medium board · 2 items · ACME Contracting · General');
    expect(all).toContain('Ahmed Hussain');
    expect(all).toContain('Corner pieces');
    expect(all.some(x => x.includes('Tile 2'))).toBe(true);
    expect(all).toContain('Prepared');
    expect(all).toContain('Reject');
  });

  it('Prepared is one tap', async () => {
    const r = render(card({}));
    await press(r, 'Prepared');
    expect(mockErpCall.mock.calls).toEqual([['durar_sample_board_decide', {name: 'SBO-2026-00001', action: 'Prepared', reason: ''}, 's1']]);
  });

  it('after a decision worked the buttons go (the card redraws when ERP posts it)', async () => {
    const r = render(card({}));
    await press(r, 'Prepared');
    expect(r.root.findAll(n => n.props.accessibilityLabel === 'Reject' && typeof n.props.onPress === 'function')).toHaveLength(0);
  });

  it('a press on a board already decided says what stands', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockErpCall.mockResolvedValue({message: {status: 'Rejected', decided_by: 'maker2@dm.sa', already: true}});
    const r = render(card({}));
    await press(r, 'Prepared');
    expect(alert).toHaveBeenCalledWith('Sample board', 'Already rejected. The card will update.');
    alert.mockRestore();
  });

  it('Reject asks first; Cancel sends nothing', async () => {
    const r = render(card({}));
    await press(r, 'Reject');
    expect(texts(r)).toContain('Reject this sample board request?');
    expect(mockErpCall).not.toHaveBeenCalled();
    await press(r, 'Cancel');
    expect(mockErpCall).not.toHaveBeenCalled();
    expect(texts(r)).not.toContain('Reject this sample board request?');
  });

  it('Reject with a reason sends it', async () => {
    const r = render(card({}));
    await press(r, 'Reject');
    act(() => r.root.findByType(TextInput).props.onChangeText('No stock'));
    await press(r, 'Reject the request');
    expect(mockErpCall.mock.calls).toEqual([['durar_sample_board_decide', {name: 'SBO-2026-00001', action: 'Rejected', reason: 'No stock'}, 's1']]);
  });

  it('a decided card folds to a line without buttons, and opens with a tap', async () => {
    const r = render(card({state: 'Rejected', decidedBy: {user: 'irfanali@dm.sa', name: 'Irfan Ali'}, decidedOn: '2026-12-20 16:05:00', reason: 'No stock'}, 'm-rej'));
    let all = texts(r);
    expect(all).not.toContain('Prepared');
    expect(all.some(x => x.includes('Rejected by Irfan Ali'))).toBe(true);
    await act(async () => {
      r.root.find(n => typeof n.props.onPress === 'function' && n.props.accessibilityHint === 'Tap to open the card').props.onPress();
    });
    all = texts(r);
    expect(all.some(x => x.includes('No stock'))).toBe(true);
    expect(all).not.toContain('Prepared');
  });
});
