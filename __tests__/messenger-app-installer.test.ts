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
let mockProgressSteps: [number | string, number | string][] = []; // what the download reports as it goes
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
    // Like blob-util's StatefulPromise: .progress() registers the listener, then the download runs.
    fetch: () => {
      let onProgress: ((received: number | string, total: number | string) => void) | null = null;
      const done = Promise.resolve().then(async () => {
        for (const [got, total] of mockProgressSteps) onProgress?.(got, total);
        const r = await mockFetch(path);
        mockFiles.set(path, r.sha);
        return {info: () => ({status: r.status})};
      });
      return Object.assign(done, {
        progress: (_config: unknown, fn: typeof onProgress) => {
          onProgress = fn;
          return done;
        },
      });
    },
  }),
}));

import {
  downloadProgress,
  downloadUpdate,
  installedApp,
  installUpdate,
  isNewer,
  versionLabel,
  watchDownload,
  type AppOffer,
} from '../src/messenger/appInstaller';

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
  mockProgressSteps = [];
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
  it('marks a Google Play install, which is never offered an APK', async () => {
    mockNative.appVersion = async () => ({versionCode: 4, versionName: '1.3', store: true});
    mockNative.installUpdate = async () => true;
    const v = await installedApp();
    expect(v).toEqual({versionCode: 4, versionName: '1.3', updater: false, store: true});
    expect(isNewer(offer(5), v)).toBe(false);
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

describe('download progress (so the person sees it moving and does not tap again)', () => {
  const MB = 1024 * 1024;
  it('reports each step to whoever is watching, then stops', async () => {
    mockProgressSteps = [
      [10 * MB, 100 * MB],
      ['50000000', '104857600'], // blob-util can report numbers as strings
    ];
    const seen: (ReturnType<typeof downloadProgress> | null)[] = [];
    const stop = watchDownload(p => seen.push(p as any));
    await downloadUpdate(offer(3));
    stop();
    // At once "0 of 100 MB" (the offered size), then each step as it arrives.
    expect(seen.slice(0, 3)).toEqual([
      {received: 0, total: 100 * MB},
      {received: 10 * MB, total: 100 * MB},
      {received: 50000000, total: 104857600},
    ]);
    expect(seen[seen.length - 1]).toBeNull(); // finished: no download under way
  });
  it('uses the offered size when the server does not say how big the file is', async () => {
    mockProgressSteps = [[25 * MB, -1]];
    const seen: any[] = [];
    const stop = watchDownload(p => seen.push(p));
    await downloadUpdate(offer(3));
    stop();
    expect(seen).toContainEqual({received: 25 * MB, total: 100 * MB});
  });
  it('a second watcher (the prompt, opened while the Wi-Fi download runs) gets the latest step at once', async () => {
    let release!: () => void;
    mockFetch.mockImplementationOnce(() => new Promise(r => (release = () => r({status: 200, sha: SHA}))) as any);
    mockProgressSteps = [[40 * MB, 100 * MB]];
    const running = downloadUpdate(offer(3));
    await new Promise(r => setTimeout(r, 0));
    const seen: any[] = [];
    const stop = watchDownload(p => seen.push(p));
    expect(seen).toEqual([{received: 40 * MB, total: 100 * MB}]);
    // Tapping Update meanwhile joins the same download instead of starting another.
    const again = downloadUpdate(offer(3));
    release();
    expect(await running).toBe(await again);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    stop();
  });
  it('turns a step into a percentage and megabytes', () => {
    expect(downloadProgress({received: 35 * MB, total: 100 * MB})).toEqual({
      received: 35 * MB,
      total: 100 * MB,
      percent: 35,
      gotMb: 35,
      totalMb: 100,
    });
    expect(downloadProgress({received: 0, total: 0}).percent).toBe(0);
    expect(downloadProgress({received: 120, total: 100}).percent).toBe(100);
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
