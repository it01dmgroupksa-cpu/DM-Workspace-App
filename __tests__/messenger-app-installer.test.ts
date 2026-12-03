import {beforeEach, describe, expect, it, jest} from '@jest/globals';

// The Android in-app updater (appInstaller.ts): which version is newer, how the APK is
// downloaded and checked, and what tapping Update does on builds with and without the updater.

const mockPlatform = {OS: 'android'};
const mockNative: any = {};
const mockOpenURL = jest.fn(async (_url: string) => true);
jest.mock('react-native', () => ({
  get Platform() {
    return mockPlatform;
  },
  get NativeModules() {
    return {DmCalls: mockNative};
  },
  Linking: {openURL: (url: string) => mockOpenURL(url)},
}));

const mockFiles = new Map<string, string>(); // path -> sha256 of its content
const mockFetch = jest.fn(async (_path: string): Promise<{status: number; sha: string}> => ({status: 200, sha: 'a'.repeat(64)}));
jest.mock('react-native-blob-util', () => ({
  fs: {
    dirs: {CacheDir: '/cache'},
    isDir: async (p: string) => p === '/cache/updates' || [...mockFiles.keys()].some(f => f.startsWith(p + '/')),
    mkdir: async () => {},
    ls: async (p: string) => [...mockFiles.keys()].filter(f => f.startsWith(p + '/')).map(f => f.slice(p.length + 1)),
    exists: async (p: string) => mockFiles.has(p),
    hash: async (p: string) => mockFiles.get(p) ?? '',
    unlink: async (p: string) => {
      for (const f of [...mockFiles.keys()]) if (f === p || f.startsWith(p + '/')) mockFiles.delete(f);
    },
  },
  config: ({path}: {path: string}) => ({
    fetch: async () => {
      const r = await mockFetch(path);
      mockFiles.set(path, r.sha);
      return {info: () => ({status: r.status})};
    },
  }),
}));

import {downloadUpdate, installedApp, installUpdate, isNewer, versionLabel, type AppOffer} from '../src/messenger/appInstaller';

const SHA = 'a'.repeat(64);
const offer = (versionCode = 2, over: Partial<AppOffer> = {}): AppOffer => ({
  versionCode,
  versionName: '1.1',
  notes: '',
  size: 100 * 1024 * 1024,
  sha256: SHA,
  url: 'https://panel.example/api/messenger/v1/app/android?t=x',
  ...over,
});
const withUpdater = {versionCode: 2, versionName: '1.1', updater: true};
const firstBuild = {versionCode: 1, versionName: '1.0', updater: false};

beforeEach(() => {
  mockPlatform.OS = 'android';
  for (const k of Object.keys(mockNative)) delete mockNative[k];
  mockFiles.clear();
  mockFetch.mockClear();
  mockOpenURL.mockClear();
});

describe('which app version is installed', () => {
  it('reads the version from builds with the updater', async () => {
    mockNative.appVersion = async () => ({versionCode: 3, versionName: '1.2'});
    mockNative.installUpdate = async () => true;
    const v = await installedApp();
    expect(v).toEqual({versionCode: 3, versionName: '1.2', updater: true});
    expect(versionLabel(v!)).toBe('1.2 (3)');
  });
  it('treats builds without it as the first build, version 1', async () => {
    mockNative.deviceId = async () => 'x';
    expect(await installedApp()).toEqual(firstBuild);
  });
  it('is not offered on iPhone', async () => {
    mockPlatform.OS = 'ios';
    expect(await installedApp()).toBeNull();
  });
});

describe('which offer is newer', () => {
  it('offers only a higher version with a checksum and an https link', () => {
    expect(isNewer(offer(2), firstBuild)).toBe(true);
    expect(isNewer(offer(2), withUpdater)).toBe(false);
    expect(isNewer(offer(1), firstBuild)).toBe(false);
    expect(isNewer(offer(3, {sha256: 'nope'}), withUpdater)).toBe(false);
    expect(isNewer(offer(3, {url: 'http://panel.example/x'}), withUpdater)).toBe(false);
    expect(isNewer(null, withUpdater)).toBe(false);
    expect(isNewer(offer(3), null)).toBe(false);
  });
});

describe('downloading the update', () => {
  it('downloads into the cache updates folder and checks the SHA-256', async () => {
    expect(await downloadUpdate(offer(3))).toBe('/cache/updates/durar-3.apk');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
  it('reuses a finished download instead of fetching 100 MB again', async () => {
    mockFiles.set('/cache/updates/durar-3.apk', SHA);
    expect(await downloadUpdate(offer(3))).toBe('/cache/updates/durar-3.apk');
    expect(mockFetch).not.toHaveBeenCalled();
  });
  it('drops an older version left in the folder', async () => {
    mockFiles.set('/cache/updates/durar-2.apk', SHA);
    await downloadUpdate(offer(3));
    expect(mockFiles.has('/cache/updates/durar-2.apk')).toBe(false);
  });
  it('throws away a damaged download (wrong checksum)', async () => {
    mockFetch.mockImplementationOnce(async () => ({status: 200, sha: 'b'.repeat(64)}));
    await expect(downloadUpdate(offer(3))).rejects.toThrow(/damaged/);
    expect(mockFiles.has('/cache/updates/durar-3.apk')).toBe(false);
  });
  it('throws away a refused download (expired link)', async () => {
    mockFetch.mockImplementationOnce(async () => ({status: 401, sha: ''}));
    await expect(downloadUpdate(offer(3))).rejects.toThrow(/401/);
    expect(mockFiles.size).toBe(0);
  });
});

describe('tapping Update', () => {
  it('on the first builds, opens the download link in the browser', async () => {
    expect(await installUpdate(offer(2), firstBuild, null)).toBe('browser');
    expect(mockOpenURL).toHaveBeenCalledWith(offer(2).url);
  });
  it('asks for "Install unknown apps" first when Android has it off', async () => {
    mockNative.installUpdate = jest.fn(async () => true);
    mockNative.canInstallApps = async () => false;
    mockNative.openInstallSettings = jest.fn();
    expect(await installUpdate(offer(3), withUpdater, '/cache/updates/durar-3.apk')).toBe('needs-permission');
    expect(mockNative.openInstallSettings).toHaveBeenCalled();
    expect(mockNative.installUpdate).not.toHaveBeenCalled();
  });
  it("explains an APK Android would refuse (another signing key) instead of opening the installer", async () => {
    mockNative.installUpdate = jest.fn(async () => true);
    mockNative.canInstallApps = async () => true;
    mockNative.updateProblem = async () => 'This update is signed with a different key';
    expect(await installUpdate(offer(3), withUpdater, '/cache/updates/durar-3.apk')).toEqual({
      problem: 'This update is signed with a different key',
    });
    expect(mockNative.installUpdate).not.toHaveBeenCalled();
  });
  it("opens Android's installer for a good APK", async () => {
    mockNative.installUpdate = jest.fn(async () => true);
    mockNative.canInstallApps = async () => true;
    mockNative.updateProblem = async () => null;
    expect(await installUpdate(offer(3), withUpdater, '/cache/updates/durar-3.apk')).toBe('installer');
    expect(mockNative.installUpdate).toHaveBeenCalledWith('/cache/updates/durar-3.apk');
    expect(mockOpenURL).not.toHaveBeenCalled();
  });
});
