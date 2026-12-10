import {beforeEach, describe, expect, it, jest} from '@jest/globals';

// Tapping a file in a chat on Android (downloads.ts saveFile): the Download Manager takes a while
// for a big file (an APK is 100 MB), and each tap used to start another download ("app-1.apk",
// "app-2.apk"…). Now a tap during a download joins it, the chat shows it is downloading, and a
// file saved already asks Open or Download again.

const mockAlert = jest.fn();
jest.mock('react-native', () => ({Platform: {OS: 'android'}, Alert: {alert: (...a: unknown[]) => mockAlert(...a)},Share: {share: jest.fn()}}));
jest.mock('../src/messenger/i18n', () => ({t: (key: string) => key}));
jest.mock('../src/messenger/config', () => ({PANEL_ORIGIN: 'https://panel.example'}));

let mockFetches = 0;
let mockFinish: (() => void)[] = [];
let mockExists = true;
jest.mock('react-native-blob-util', () => ({
  fs: {
    dirs: {CacheDir: '/cache', LegacyDownloadDir: '/sdcard/Download'},
    exists: async () => mockExists,
  },
  android: {actionViewIntent: jest.fn(async () => {})},
  config: ({addAndroidDownloads}: {addAndroidDownloads: {path: string}}) => ({
    fetch: () => {
      mockFetches++;
      return new Promise(resolve => {
        mockFinish.push(() => resolve({path: () => addAndroidDownloads.path, info: () => ({status: 200})}));
      });
    },
  }),
}));

import {isSaving, saveFile, watchSaving} from '../src/messenger/downloads';

const APK = {id: 'f1', name: 'durar-5.apk', size: 100 * 1024 * 1024, url: 'https://panel.example/f/1', mime: 'application/vnd.android.package-archive'};
const tick = () => new Promise(r => setTimeout(r, 0));
const buttons = () => (mockAlert.mock.calls.at(-1)?.[2] ?? []) as {text: string; onPress?: () => void}[];

describe('saving a chat file on Android', () => {
  beforeEach(() => {
    mockFetches = 0;
    mockFinish = [];
    mockExists = true;
    mockAlert.mockClear();
  });

  it('downloads once however often the file is tapped while it downloads', async () => {
    const file = {...APK, id: 'once'};
    const seen: boolean[] = [];
    const stop = watchSaving(() => seen.push(isSaving(file)));
    const taps = [saveFile(file), saveFile(file), saveFile(file)];
    await tick();
    expect(isSaving(file)).toBe(true);
    expect(mockFetches).toBe(1);
    mockFinish.forEach(f => f());
    await Promise.all(taps);
    expect(isSaving(file)).toBe(false);
    expect(seen).toContain(true);
    expect(seen.at(-1)).toBe(false);
    expect(mockAlert.mock.calls.filter(c => c[0] === 'download.saved')).toHaveLength(1);
    stop();
  });

  it('asks Open or Download again for a file saved already', async () => {
    const file = {...APK, id: 'again'};
    const first = saveFile(file);
    await tick();
    mockFinish.forEach(f => f());
    await first;
    mockAlert.mockClear();
    await saveFile(file);
    expect(mockFetches).toBe(1);
    expect(mockAlert.mock.calls[0][0]).toBe('download.already');
    expect(buttons().map(b => b.text)).toEqual(['cancel', 'download.again', 'open']);
    buttons()[1].onPress?.();
    await tick();
    expect(mockFetches).toBe(2);
  });

  it('downloads again when the saved file was deleted', async () => {
    const file = {...APK, id: 'gone'};
    const first = saveFile(file);
    await tick();
    mockFinish.forEach(f => f());
    await first;
    mockExists = false;
    mockAlert.mockClear();
    const second = saveFile(file);
    await tick();
    expect(mockFetches).toBe(2);
    mockFinish.at(-1)?.();
    await second;
    expect(mockAlert.mock.calls[0][0]).toBe('download.saved');
  });
});
