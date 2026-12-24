import {afterEach, expect, it, jest} from '@jest/globals';
import React from 'react';
import {Alert, Text} from 'react-native';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

// The delivery note card: the warehouse card takes a loaded and an unloaded photo, and never assigns a driver.
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@react-native-community/netinfo', () => ({addEventListener: jest.fn()}));
jest.mock('expo-location', () => ({}));
jest.mock('expo-image-picker', () => ({}));
jest.mock('react-native-blob-util', () => ({fs: {dirs: {DocumentDir: '/docs'}}}));
jest.mock('../src/messenger/session', () => ({currentSession: () => ({sid: 's', user: 'x'}), erpCall: jest.fn()}));
jest.mock('../src/messenger/errorLog', () => ({logError: jest.fn()}));
jest.mock('../src/messenger/components/MediaViewer', () => ({Pdf: () => null}));
jest.mock('../src/messenger/downloads', () => ({loadErpPdfViewer: jest.fn()}));
jest.mock('../src/twoFactor', () => ({deviceLang: () => 'en'}));

import {DeliveryCard} from '../src/messenger/components/DeliveryCard';

let tree: ReactTestRenderer | null = null;
afterEach(() => {
  act(() => tree?.unmount());
  tree = null;
});
function texts(over: Record<string, unknown>) {
  const approval = {doctype: 'Delivery Note', card: 'warehouse', name: 'DN-1', state: 'Submitted', docstatus: 1, modified: 'x', deliveryBy: 'DM Vehicle', driver: null, lines: [], proofs: [], trip: [], ...over};
  act(() => {
    tree = create(<DeliveryCard m={{id: 'm1', approval} as any} />);
  });
  return tree!.root.findAllByType(Text).map(t => [t.props.children].flat(3).join(''));
}

it('offers the loaded and unloaded photos on the warehouse card, and no driver picker', () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const seen = texts({});
  expect(seen).toEqual(expect.arrayContaining(['Upload loaded photo', 'Upload unloaded photo', 'Upload signed delivery note']));
  expect(seen.join('\n')).not.toMatch(/assign driver/i);
  const button = tree!.root.findAll(n => n.props.accessibilityRole === 'button' && !!n.props.onPress && n.findAllByType(Text).some(t => t.props.children === 'Upload loaded photo')).pop()!;
  act(() => button.props.onPress());
  expect(alert.mock.calls[0].slice(0, 2)).toEqual(['Loaded photo', 'Take a photo of the loaded goods, or choose one.']);
});
it('says who uploaded one, and lets it be replaced', () => {
  const seen = texts({proofs: [{kind: 'Loaded photo', by: 'Irfan', at: '2026-01-05 09:00:00', name: 'P1'}]});
  expect(seen).toContain('Loaded photo uploaded · Irfan · 5 Jan 09:00');
  expect(seen).toEqual(expect.arrayContaining(['Loaded photo again', 'Upload unloaded photo']));
});
it('leaves the driver card as it was', () => {
  expect(texts({card: 'driver'}).join('\n')).not.toMatch(/loaded photo/i);
});
