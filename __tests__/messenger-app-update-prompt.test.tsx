import {beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import {Text} from 'react-native';

// "Update application" (AppUpdatePrompt): after Update, the person must see that something is
// happening, and a second tap must not start the download again.

const MB = 1024 * 1024;
const mockOffer = {
  versionCode: 3,
  versionName: '1.2',
  notes: '',
  size: 100 * MB,
  sha256: 'a'.repeat(64),
  url: 'https://panel.example/api/messenger/v1/app/android?t=x',
};
jest.mock('../src/messenger/store', () => ({
  useMessenger: () => ({messenger: {state: {androidApp: mockOffer}}}),
}));
jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    addEventListener: (fn: any) => (
      fn({isConnected: true, type: 'cellular'}), () => {}
    ),
  },
}));

let mockInstalled: any = null;
let mockWatcher: ((p: any) => void) | null = null;
const mockInstallUpdate = jest.fn(
  async (..._a: any[]): Promise<any> => 'browser',
);
const mockDownload = jest.fn(
  (_o: any): Promise<string> => new Promise(() => {}),
);
jest.mock('../src/messenger/appInstaller', () => {
  const actual: any = jest.requireActual('../src/messenger/appInstaller');
  return {
    ...actual,
    installedApp: async () => mockInstalled,
    clearDownloads: async () => {},
    downloadUpdate: (o: any) => mockDownload(o),
    installUpdate: (...a: any[]) => mockInstallUpdate(...a),
    watchDownload: (fn: any) => {
      mockWatcher = fn;
      return () => {};
    },
  };
});

import {AppUpdatePrompt} from '../src/messenger/components/AppUpdatePrompt';

const texts = (r: ReactTestRenderer) =>
  r.root.findAllByType(Text).map(t => [t.props.children].flat().join(''));
const updateButton = (r: ReactTestRenderer) =>
  r.root.findAll(
    n =>
      n.props.accessibilityRole === 'button' &&
      typeof n.props.onPress === 'function' &&
      n.props.disabled !== undefined,
    {deep: true},
  )[0];

async function render() {
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(<AppUpdatePrompt />);
  });
  return r;
}

beforeEach(() => {
  mockInstallUpdate.mockClear();
  mockDownload.mockClear();
  mockWatcher = null;
});

describe('first builds (download in the browser)', () => {
  beforeEach(() => {
    mockInstalled = {versionCode: 1, versionName: '1.0', updater: false};
  });
  it('says the download started in the browser and locks Update so it is not downloaded twice', async () => {
    const r = await render();
    expect(texts(r)).toContain('Update');
    await act(async () => {
      updateButton(r).props.onPress();
    });
    expect(texts(r)).toContain('Downloading in browser…');
    expect(
      texts(r).some(
        t => t.includes('started in your browser') && t.includes('100 MB'),
      ),
    ).toBe(true);
    expect(updateButton(r).props.disabled).toBe(true);
    await act(async () => {
      updateButton(r).props.onPress(); // a stray second tap
    });
    expect(mockInstallUpdate).toHaveBeenCalledTimes(1);
  });
});

describe('builds with the updater, on mobile data (download inside the app)', () => {
  beforeEach(() => {
    mockInstalled = {versionCode: 2, versionName: '1.1', updater: true};
  });
  it('shows how far the download is and keeps Update locked meanwhile', async () => {
    const r = await render();
    await act(async () => {
      updateButton(r).props.onPress();
    });
    await act(async () => {
      mockWatcher?.({received: 35 * MB, total: 100 * MB});
    });
    expect(texts(r)).toContain('35%  ·  35 of 100 MB');
    expect(texts(r)).toContain('Downloading…');
    expect(updateButton(r).props.disabled).toBe(true);
    await act(async () => {
      updateButton(r).props.onPress();
    });
    expect(mockDownload).toHaveBeenCalledTimes(1);
  });
});
