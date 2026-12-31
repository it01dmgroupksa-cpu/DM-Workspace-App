import {afterEach, expect, it, jest} from '@jest/globals';
import React from 'react';
import {Alert, Text} from 'react-native';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

// The delivery note card: the warehouse card takes a loaded photo, and never assigns a driver.
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@react-native-community/netinfo', () => ({addEventListener: jest.fn()}));
jest.mock('expo-location', () => ({}));
const mockCamera = jest.fn<() => Promise<unknown>>();
jest.mock('expo-image-picker', () => ({requestCameraPermissionsAsync: async () => ({granted: true}), launchCameraAsync: () => mockCamera()}));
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

import {DeliveryCard} from '../src/messenger/components/DeliveryCard';
import {Pdf, ZoomableImage} from '../src/messenger/components/MediaViewer';
import {PdfPrint} from '../src/messenger/components/PdfPrint';
import {relay} from '../src/messenger/api';
import {loadErpPdfViewer} from '../src/messenger/downloads';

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

it('offers the loaded photo on the warehouse card (it only loads), and no driver picker', () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const seen = texts({});
  expect(seen).toEqual(expect.arrayContaining(['Upload loaded photo', 'Upload signed delivery note']));
  expect(seen).not.toContain('Upload unloaded photo');
  expect(seen.join('\n')).not.toMatch(/assign driver/i);
  const button = tree!.root.findAll(n => n.props.accessibilityRole === 'button' && !!n.props.onPress && n.findAllByType(Text).some(t => t.props.children === 'Upload loaded photo')).pop()!;
  act(() => button.props.onPress());
  expect(alert.mock.calls[0].slice(0, 2)).toEqual(['Loaded photo', 'Take a photo of the loaded goods, or choose one.']);
});
it('says who uploaded one, and lets it be replaced', () => {
  const seen = texts({proofs: [{kind: 'Loaded photo', by: 'Irfan', at: '2026-01-05 09:00:00', name: 'P1'}]});
  expect(seen).toContain('Loaded photo uploaded · Irfan · 5 Jan 09:00');
  expect(seen).toContain('Loaded photo again');
});
it('leaves the driver card as it was', () => {
  expect(texts({card: 'driver'}).join('\n')).not.toMatch(/loaded photo/i);
});

// The coordinators open what the driver or the warehouse uploaded, from the card (2026-12-30).
const PHOTO = {kind: 'Delivered photo', by: 'Sam', at: '2026-01-05 15:10:43', name: 'DNP-1'};
async function press(label: string) {
  const line = tree!.root.findAll(n => n.props.accessibilityLabel === label && !!n.props.onPress).pop()!;
  await act(async () => line.props.onPress());
}
const answer = (url: string) => (relay as any).mockResolvedValueOnce({url});
it('opens the delivered photo and the signed note from the driver card', async () => {
  const seen = texts({card: 'driver', proofs: [PHOTO, {...PHOTO, kind: 'Signed delivery note', name: 'DNP-2'}]});
  expect(seen).toEqual(expect.arrayContaining(['Delivered photo uploaded · Sam · 5 Jan 15:10', 'Signed delivery note uploaded · Sam · 5 Jan 15:10', 'View']));
  answer('https://panel.example/f?t=1');
  await press('Open delivered photo');
  expect((relay as any).mock.calls.pop()).toEqual(['deliveries.file', {messageId: 'm1', proof: 'DNP-1'}]);
  expect(tree!.root.findByType(ZoomableImage).props.url).toBe('https://panel.example/f?t=1');
});
it('says what the panel says when it cannot open', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  alert.mockClear();
  texts({proofs: [PHOTO]});
  (relay as any).mockRejectedValueOnce(new Error('This photo is not on the card.'));
  await press('Open delivered photo');
  expect(alert.mock.calls[0]).toEqual(['Delivered photo', 'This photo is not on the card.']);
  expect(tree!.root.findAllByType(ZoomableImage)).toHaveLength(0);
});
it("opens the warehouse card's PDF through the panel, not the reader's ERP access", async () => {
  texts({});
  answer('https://panel.example/f?t=2');
  (loadErpPdfViewer as any).mockResolvedValueOnce({html: 'x', baseUrl: 'y', path: 'z'});
  const button = tree!.root.findAll(n => n.props.accessibilityRole === 'button' && !!n.props.onPress && n.findAllByType(Text).some(t => t.props.children === 'PDF')).pop()!;
  await act(async () => button.props.onPress());
  expect((relay as any).mock.calls.pop()).toEqual(['deliveries.file', {messageId: 'm1'}]);
  expect((loadErpPdfViewer as any).mock.calls[0][0]).toBe('https://panel.example/f?t=2');
  expect(tree!.root.findByType(PdfPrint).props).toEqual({path: 'z', name: 'DN-1'});
});
it("does not offer Print on the customer's invoice", async () => {
  texts({payment: {terms: 'Cash in Warehouse'}, invoices: [{name: 'SI-1', submitted: true}]});
  (loadErpPdfViewer as any).mockResolvedValueOnce({html: 'x', baseUrl: 'y', path: 'z'});
  const button = tree!.root.findAll(n => !!n.props.onPress && n.findAllByType(Text).some(t => /nvoice/.test([t.props.children].flat(3).join('')))).pop()!;
  await act(async () => button.props.onPress());
  expect(tree!.root.findAllByType(Pdf)).toHaveLength(1);
  expect(tree!.root.findAllByType(PdfPrint)).toHaveLength(0);
});

// Each step needs a photo (2026-12-30).
it('records no step when the driver closes the camera, and opens a step\'s photo', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  alert.mockClear();
  const seen = texts({card: 'driver', trip: [{step: 'Warehouse In', at: '2026-01-05 10:41:00', lat: 1, lng: 1}], proofs: [{...PHOTO, kind: 'Warehouse In photo', name: 'DNP-7'}]});
  expect(seen).toContain('Warehouse Out');
  const before = (relay as any).mock.calls.length;
  const button = tree!.root.findAll(n => n.props.accessibilityRole === 'button' && !!n.props.onPress && n.findAllByType(Text).some(t => t.props.children === 'Warehouse Out')).pop()!;
  act(() => button.props.onPress());
  const [, , buttons] = alert.mock.calls[0] as any;
  expect(buttons.map((b: any) => b.text)).toEqual(['Cancel', 'Take photo']);
  mockCamera.mockResolvedValueOnce({canceled: true});
  await act(async () => buttons[1].onPress());
  expect(alert.mock.calls.pop()![1]).toMatch(/Not saved: take a photo/);
  expect((relay as any).mock.calls).toHaveLength(before);
  answer('https://panel.example/in');
  await press('Open Warehouse In photo');
  expect((relay as any).mock.calls.pop()[1]).toEqual({messageId: 'm1', proof: 'DNP-7'});
  expect(tree!.root.findByType(ZoomableImage).props.url).toBe('https://panel.example/in');
});
it('has the PDF on the warehouse card only: the driver gets the printed note', () => {
  expect(texts({})).toContain('PDF');
  act(() => tree?.unmount());
  const driver = texts({card: 'driver'});
  expect(driver).not.toContain('PDF');
  expect(driver).toContain('Open in ERP');
});
it('says where to deliver on the driver card only', () => {
  const site = {project: 'Tower A', address: 'Olaya', maps: 'https://maps.google.com/?q=1,1'};
  expect(texts({site}).join('\n')).not.toMatch(/Deliver to|Olaya|site on map/);
  act(() => tree?.unmount());
  expect(texts({card: 'driver', site}).join('\n')).toMatch(/Deliver to · Tower A[\s\S]*Olaya/);
});
it('lets the warehouse card view every photo, the recorded steps\' too', () => {
  const at = '2026-01-05 10:41:00';
  const kinds = ['Loaded photo', 'Signed delivery note', 'Delivered photo', 'Warehouse In photo'];
  const seen = texts({trip: [{step: 'Warehouse In', at}], proofs: kinds.map((kind, i) => ({kind, at, by: 'X', name: `P${i}`}))});
  expect(seen.filter(s => s === 'View')).toHaveLength(4);
  expect(seen).toContain('Warehouse In');
  expect(seen).not.toContain('Site In');
});
