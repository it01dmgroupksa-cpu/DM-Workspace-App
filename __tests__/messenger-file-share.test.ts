import {beforeEach, describe, expect, it, jest} from '@jest/globals';

// Share in Messenger's file viewer (downloads.ts shareFile / shareLocal) and Download of an approval
// card's PDF (saveLocalPdf). Android shares through DmCallsModule.shareFile, which only builds from
// 2026-12-14 have; older installs show no Share button. A chat file comes through the counted
// "&download=1" link, so the panel's download rule applies to sharing too.

const mockNative: {DmCalls: Record<string, unknown> | undefined} = {DmCalls: undefined};
const mockAlert = jest.fn();
const mockShare = jest.fn(async (..._a: unknown[]) => ({}));
const mockPlatform: {OS: string; Version: number} = {OS: 'android', Version: 34};
jest.mock('react-native', () => ({
  // Read when used: the imports below run before this file's variables are set.
  Platform: {
    get OS() {
      return mockPlatform.OS;
    },
    get Version() {
      return mockPlatform.Version;
    },
  },
  NativeModules: {
    get DmCalls() {
      return mockNative.DmCalls;
    },
  },
  Alert: {alert: (...a: unknown[]) => mockAlert(...a)},
  Share: {share: (...a: unknown[]) => mockShare(...a)},
}));
jest.mock('../src/messenger/i18n', () => ({t: (key: string) => key}));
jest.mock('../src/messenger/config', () => ({PANEL_ORIGIN: 'https://panel.example'}));

const mockFetched: string[] = [];
const mockCopied: unknown[][] = [];
const mockView = jest.fn(async (..._a: unknown[]) => {});
jest.mock('react-native-blob-util', () => ({
  fs: {
    dirs: {CacheDir: '/cache', LegacyDownloadDir: '/sdcard/Download'},
    mkdir: async () => {},
    unlink: async () => {},
    stat: async () => null,
    lstat: async () => [],
    exists: async () => false,
    cp: async () => {},
    scanFile: async () => {},
  },
  MediaCollection: {copyToMediaStore: async (...a: unknown[]) => (mockCopied.push(a), 'content://downloads/1')},
  android: {actionViewIntent: (...a: unknown[]) => mockView(...a)},
  config: () => ({
    fetch: async (_m: string, url: string) => {
      mockFetched.push(url);
      return {info: () => ({status: 200})};
    },
  }),
}));

import {canShareFiles, printLocalPdf, saveLocalPdf, shareFile, shareLocal} from '../src/messenger/downloads';

const PDF = {id: 'f9', name: 'Daily report.pdf', size: 1000, url: 'https://panel.example/f/9?sig=1', mime: 'application/pdf'};

describe('Share in the file viewer', () => {
  beforeEach(() => {
    mockNative.DmCalls = undefined;
    mockPlatform.OS = 'android';
    mockPlatform.Version = 34;
    mockFetched.length = 0;
    mockCopied.length = 0;
    mockShare.mockClear();
    mockAlert.mockClear();
  });

  it('an Android app built before FileShare shows no Share button', async () => {
    expect(canShareFiles()).toBe(false);
    await expect(shareLocal('/cache/doc-pdf/x.pdf', 'application/pdf', 'x.pdf')).rejects.toThrow('viewer.share.update');
  });

  it('Android shares the file itself through the counted download link and the share sheet', async () => {
    const shareFileNative = jest.fn(async (..._a: unknown[]) => true);
    mockNative.DmCalls = {shareFile: shareFileNative};
    expect(canShareFiles()).toBe(true);
    await shareFile(PDF);
    expect(mockFetched).toEqual(['https://panel.example/f/9?sig=1&download=1']);
    expect(shareFileNative).toHaveBeenCalledWith('/cache/open/f9/Daily report.pdf', 'application/pdf', 'Daily report.pdf');
  });

  it('a file the panel does not let you download cannot be shared either', async () => {
    mockNative.DmCalls = {shareFile: jest.fn()};
    await expect(shareFile({...PDF, canDownload: false})).rejects.toThrow('downloads.not.permitted');
    expect(mockFetched).toEqual([]);
  });

  it('iPhone always has Share: the share sheet with the file', async () => {
    mockPlatform.OS = 'ios';
    expect(canShareFiles()).toBe(true);
    await shareLocal('/cache/doc-pdf/SO-1.pdf', 'application/pdf', 'SO-1.pdf');
    expect(mockShare).toHaveBeenCalledWith({url: 'file:///cache/doc-pdf/SO-1.pdf', title: 'SO-1.pdf'});
  });

  it("Download of an approval card's PDF puts it in Downloads on Android 10+", async () => {
    await saveLocalPdf('/cache/doc-pdf/SO-1.pdf', 'SO-1');
    expect(mockCopied).toEqual([[{name: 'SO-1.pdf', parentFolder: '', mimeType: 'application/pdf'}, 'Download', '/cache/doc-pdf/SO-1.pdf']]);
    expect(mockAlert.mock.calls[0][0]).toBe('download.saved');
  });

  it('Print opens the PDF in an app that prints on Android, and the share sheet on iPhone', async () => {
    mockView.mockClear();
    await printLocalPdf('/cache/doc-pdf/DN-1.pdf', 'DN-1.pdf');
    expect(mockView.mock.calls).toEqual([['/cache/doc-pdf/DN-1.pdf', 'application/pdf']]);
    expect(mockCopied).toEqual([]);
    mockView.mockRejectedValueOnce(new Error('No app installed for application/pdf'));
    await expect(printLocalPdf('/cache/doc-pdf/DN-1.pdf', 'DN-1.pdf')).rejects.toThrow('Install a PDF reader');
    mockPlatform.OS = 'ios';
    await printLocalPdf('/cache/doc-pdf/DN-1.pdf', 'DN-1.pdf');
    expect(mockShare).toHaveBeenCalledWith({url: 'file:///cache/doc-pdf/DN-1.pdf', title: 'DN-1.pdf'});
  });
});
