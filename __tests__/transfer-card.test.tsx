import {afterEach, expect, it, jest} from '@jest/globals';
import React from 'react';
import {Text} from 'react-native';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

// The Material Transfer card: route, items without prices, and its PDF through the panel.
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@react-native-community/netinfo', () => ({addEventListener: jest.fn()}));
jest.mock('expo-location', () => ({}));
jest.mock('expo-image-picker', () => ({}));
jest.mock('react-native-blob-util', () => ({fs: {dirs: {DocumentDir: '/docs'}}}));
jest.mock('../src/messenger/session', () => ({currentSession: () => ({sid: 's', user: 'x'}), erpCall: jest.fn()}));
jest.mock('../src/messenger/api', () => ({relay: jest.fn()}));
jest.mock('../src/messenger/errorLog', () => ({logError: jest.fn()}));
jest.mock('../src/messenger/components/MediaViewer', () => ({Pdf: () => null, ZoomableImage: () => null}));
jest.mock('react-native-gesture-handler', () => ({GestureHandlerRootView: ({children}: any) => children}));
jest.mock('../src/messenger/downloads', () => ({loadErpPdfViewer: jest.fn()}));
jest.mock('../src/messenger/screenInsets', () => ({useScreenInsets: () => ({top: 48, bottom: 24, left: 0, right: 0})}));
jest.mock('../src/messenger/components/PdfPrint', () => ({PdfPrint: () => null}));
jest.mock('../src/twoFactor', () => ({deviceLang: () => 'en'}));

import {PdfPrint} from '../src/messenger/components/PdfPrint';
import {TransferCard} from '../src/messenger/components/TransferCard';
import {isDeliveryCard, isTransferCard} from '../src/messenger/deliveries';
import {relay} from '../src/messenger/api';
import {loadErpPdfViewer} from '../src/messenger/downloads';

let tree: ReactTestRenderer | null = null;
afterEach(() => {
  act(() => tree?.unmount());
  tree = null;
});
const line = (over = {}) => ({code: '13007706', name: 'Black Pipe', qty: 30, uom: 'PCS', kg: 2893.5, from: '31 DM STORE - DMG', to: '28 DM FACTORY - DMG', ...over});
const base = {doctype: 'Stock Entry', name: 'DM-IT-1', state: 'Submitted', date: '2026-12-29', from: ['31 DM STORE - DMG'], to: ['28 DM FACTORY - DMG'], vehicleType: 'DM Vehicle', totalWeight: 25260.3, lines: [line()], lineCount: 1};
function texts(over: Record<string, unknown> = {}) {
  act(() => {
    tree = create(<TransferCard m={{id: 'm1', approval: {...base, ...over}} as any} />);
  });
  return tree!.root.findAllByType(Text).map(t => [t.props.children].flat(3).join(''));
}

it('is told apart from a delivery note card', () => {
  expect(isTransferCard(base)).toBe(true);
  expect(isDeliveryCard(base)).toBe(false);
  expect(isTransferCard({doctype: 'Delivery Note', card: 'warehouse', state: 'Submitted'})).toBe(false);
});
it('shows the route, weight and items', () => {
  const seen = texts();
  expect(seen).toEqual(expect.arrayContaining(['Material transfer', 'DM-IT-1 · 29 Dec', '31 DM STORE - DMG', '28 DM FACTORY - DMG', '25,260 kg', '13007706 · Black Pipe', '30 PCS · 2,894 kg']));
  expect(seen.join('\n')).not.toMatch(/→/);
});
it('shows the route item by item when there are several, and opens all items', () => {
  const lines = Array.from({length: 7}, () => line());
  const seen = texts({to: ['28 DM FACTORY - DMG', '35 DM DMM - DMG'], lines, lineCount: 7});
  expect(seen.filter(x => x === '31 DM STORE - DMG → 28 DM FACTORY - DMG').length).toBe(5);
  expect(seen).toContain('All 7 items');
});
it('opens the PDF with the panel link', async () => {
  texts();
  (relay as any).mockResolvedValueOnce({url: 'https://panel.example/f?t=1'});
  (loadErpPdfViewer as any).mockResolvedValueOnce({html: '', baseUrl: '', path: '/cache/DM-IT-1.pdf'});
  const button = tree!.root.findAll(n => n.props.accessibilityLabel === 'Open the PDF' && !!n.props.onPress).pop()!;
  await act(async () => button.props.onPress());
  expect((relay as any).mock.calls.pop()).toEqual(['deliveries.file', {messageId: 'm1'}]);
  expect((loadErpPdfViewer as any).mock.calls.pop()[0]).toBe('https://panel.example/f?t=1');
  expect(tree!.root.findByType(PdfPrint).props).toEqual({path: '/cache/DM-IT-1.pdf', name: 'DM-IT-1'});
});
it('a cancelled transfer shows only the cancel', () => {
  const seen = texts({state: 'Cancelled', lines: [], cancelled: {by: 'Sam', at: '2026-12-30 09:30:00'}}).join('\n');
  expect(seen).toMatch(/Do not load or receive it/);
  expect(seen).not.toMatch(/PDF|28 DM FACTORY/);
});
