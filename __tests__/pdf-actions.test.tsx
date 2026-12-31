import {afterEach, beforeEach, expect, it, jest} from '@jest/globals';
import React from 'react';
import {Alert} from 'react-native';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

// Share and Download in the PDF header of delivery and transfer cards.
jest.mock('../src/messenger/errorLog', () => ({logError: jest.fn()}));
jest.mock('../src/messenger/whatsapp', () => ({shareErpPdf: jest.fn()}));
jest.mock('../src/messenger/downloads', () => ({canShareFiles: jest.fn(), saveLocalPdf: jest.fn(), shareLocal: jest.fn()}));

import {PdfActions} from '../src/messenger/components/PdfActions';
import {canShareFiles, saveLocalPdf, shareLocal} from '../src/messenger/downloads';
import {shareErpPdf} from '../src/messenger/whatsapp';

const m = (f: unknown) => f as jest.Mock<any>;
let tree: ReactTestRenderer;
let alert: any;
beforeEach(() => {
  jest.clearAllMocks();
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  act(() => {
    tree = create(<PdfActions path="/cache/DM-IT-1.pdf" name="DM-IT-1" />);
  });
});
afterEach(() => {
  act(() => tree.unmount());
});
const tap = (label: string) =>
  act(async () => tree.root.findAll(n => n.props.accessibilityLabel === label && !!n.props.onPress).pop()!.props.onPress());

it('shares the PDF already on the phone', async () => {
  m(canShareFiles).mockReturnValue(true);
  await tap('Share');
  expect(m(shareLocal).mock.calls).toEqual([['/cache/DM-IT-1.pdf', 'application/pdf', 'DM-IT-1.pdf']]);
  expect(shareErpPdf).not.toHaveBeenCalled();
});
it('goes to WhatsApp on an older Android build, and says so when it cannot', async () => {
  m(canShareFiles).mockReturnValue(false);
  m(shareErpPdf).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await tap('Share');
  expect(alert).not.toHaveBeenCalled();
  await tap('Share');
  expect(alert).toHaveBeenCalledTimes(1);
});
it('downloads, and shows why when it fails', async () => {
  m(saveLocalPdf).mockRejectedValueOnce(new Error('No space'));
  await tap('Download');
  expect(m(saveLocalPdf).mock.calls).toEqual([['/cache/DM-IT-1.pdf', 'DM-IT-1.pdf']]);
  expect(alert).toHaveBeenCalledWith('Download', 'No space');
});
