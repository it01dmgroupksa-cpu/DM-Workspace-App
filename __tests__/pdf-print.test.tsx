import {beforeEach, expect, it, jest} from '@jest/globals';
import {readdirSync, readFileSync} from 'fs';
import {join} from 'path';
import React from 'react';
import {Alert, StyleSheet, Text} from 'react-native';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

// Print in the PDF header of delivery and transfer cards, and that header staying below the status bar.
jest.mock('../src/messenger/errorLog', () => ({logError: jest.fn()}));
jest.mock('../src/messenger/downloads', () => ({printLocalPdf: jest.fn()}));
jest.mock('../src/messenger/screenInsets', () => ({useScreenInsets: () => ({top: 48, bottom: 24, left: 0, right: 0})}));

import {FullScreen} from '../src/messenger/components/FullScreen';
import {PdfPrint} from '../src/messenger/components/PdfPrint';
import {printLocalPdf} from '../src/messenger/downloads';

const print = printLocalPdf as unknown as jest.Mock<any>;
let alert: any;
beforeEach(() => {
  print.mockReset();
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  alert.mockClear();
});
function draw(el: React.ReactElement) {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(el);
  });
  return tree;
}

it('prints the PDF already on the phone, and says why when it cannot', async () => {
  const tree = draw(<PdfPrint path="/cache/DM-IT-1.pdf" name="DM-IT-1" />);
  const tap = () => act(async () => tree.root.findAll(n => n.props.accessibilityLabel === 'Print' && !!n.props.onPress).pop()!.props.onPress());
  print.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('No PDF reader'));
  await tap();
  expect(print.mock.calls).toEqual([['/cache/DM-IT-1.pdf', 'DM-IT-1.pdf']]);
  expect(alert).not.toHaveBeenCalled();
  await tap();
  expect(alert).toHaveBeenCalledWith('Print', 'No PDF reader');
});

it('keeps a full-screen popup below the clock and above the navigation bar', () => {
  const tree = draw(
    <FullScreen>
      <Text>PDF</Text>
    </FullScreen>,
  );
  expect(StyleSheet.flatten((tree.toJSON() as any).props.style)).toMatchObject({flex: 1, paddingTop: 48, paddingBottom: 24});
});

// React Native's SafeAreaView is an empty View on Android, so the header went behind the status bar.
it("Messenger never uses React Native's own SafeAreaView", () => {
  const root = join(__dirname, '../src/messenger');
  const files = (readdirSync(root, {recursive: true}) as string[]).filter(f => f.endsWith('.tsx'));
  expect(files.length).toBeGreaterThan(20);
  const bad = files.filter(f => /import \{[^}]*\bSafeAreaView\b[^}]*\} from 'react-native'/.test(readFileSync(join(root, f), 'utf8')));
  expect(bad).toEqual([]);
});
