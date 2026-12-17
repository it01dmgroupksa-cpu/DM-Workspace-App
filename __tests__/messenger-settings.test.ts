import {beforeEach, describe, expect, it, jest} from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {Linking} from 'react-native';

// Settings: the About details (app, build, update number from src/release.json, update id,
// runtime), the chat text size, what Messenger keeps on the phone (read only), and opening the
// phone's notification settings.

import {aboutApp, aboutText, updateNumberOf} from '../src/messenger/about';
import {scaled, setTextSize, textSize, TEXT_SCALE, TEXT_SIZES} from '../src/messenger/textSize';
import {folderBytes, storageUsage, type FsLike} from '../src/messenger/storageUsage';
import {openNotificationSettings} from '../src/messenger/settingsActions';

describe('About', () => {
  const app = {nativeApplicationVersion: '1.4', nativeBuildVersion: '5'};
  const update = {
    updateId: '0f6b2c1e-1111-2222-3333-444455556666',
    createdAt: new Date(Date.UTC(2026, 11, 17, 10)),
    runtimeVersion: '2',
    isEmbeddedLaunch: false,
    manifest: {},
  };

  it('reads the update number from src/release.json as the release script writes it', () => {
    expect(updateNumberOf({updateNumber: 41})).toBe(41);
    // A JSON module seen through an ES interop wrapper.
    expect(updateNumberOf({default: {updateNumber: 42}})).toBe(42);
    expect(aboutApp(app, update, () => ({updateNumber: 43})).updateNumber).toBe(43);
  });

  it('shows no number when the file is missing or broken, and never fails', () => {
    expect(updateNumberOf(null)).toBeNull();
    expect(updateNumberOf({updateNumber: 'seven'})).toBeNull();
    expect(updateNumberOf({updateNumber: -1})).toBeNull();
    expect(updateNumberOf({updateNumber: 2.5})).toBeNull();
    const missing = () => {
      throw new Error('Cannot find module');
    };
    expect(aboutApp(app, update, missing).updateNumber).toBeNull();
    // The real loader, with or without src/release.json in the repo (the release script adds
    // it): a whole number or none, never a failure.
    const real = aboutApp(app, update).updateNumber;
    expect(real === null || (Number.isInteger(real) && real >= 0)).toBe(true);
  });

  it("falls back to an update manifest's extra.updateNumber", () => {
    expect(updateNumberOf(null, {extra: {expoClient: {extra: {updateNumber: 9}}}})).toBe(9);
    expect(updateNumberOf(null, {extra: {updateNumber: 8}})).toBe(8);
    // The file wins over the manifest.
    expect(updateNumberOf({updateNumber: 10}, {extra: {updateNumber: 8}})).toBe(10);
  });

  it('gives version, build, update id and runtime; none for the update built into the app', () => {
    expect(aboutApp(app, update, () => null)).toEqual({
      version: '1.4',
      build: '5',
      updateNumber: null,
      updateId: update.updateId,
      updateAt: '2026-12-17T10:00:00.000Z',
      runtime: '2',
    });
    const builtIn = aboutApp(app, {...update, isEmbeddedLaunch: true}, () => null);
    expect(builtIn.updateId).toBeNull();
    expect(builtIn.updateAt).toBeNull();
  });

  it('survives a native module that throws', () => {
    const broken = {
      get nativeApplicationVersion(): string {
        throw new Error('no module');
      },
    };
    const about = aboutApp(broken, {}, () => null);
    expect(about.version).toBe('');
    expect(about.updateId).toBeNull();
    expect(about.runtime).toBeNull();
  });

  it('copies as plain lines for IT', () => {
    const about = aboutApp(app, update, () => ({updateNumber: 12}));
    expect(aboutText(about, 'android')).toBe(
      [
        'android app 1.4 (5)',
        'update #12',
        'update id 0f6b2c1e-1111-2222-3333-444455556666',
        'published 2026-12-17T10:00:00.000Z',
        'runtime 2',
      ].join('\n'),
    );
    expect(aboutText(aboutApp({}, {isEmbeddedLaunch: true}, () => null), 'ios')).toBe(
      'ios app ? (?)\nupdate id built in',
    );
  });
});

describe('Text size', () => {
  beforeEach(async () => {
    await setTextSize('normal');
  });

  it('has small, normal and large, normal unchanged', () => {
    expect(TEXT_SIZES).toEqual(['small', 'normal', 'large']);
    expect(scaled(15.5, 'normal')).toBe(15.5);
    expect(scaled(15.5, 'small')).toBe(Math.round(15.5 * TEXT_SCALE.small * 10) / 10);
    expect(scaled(15.5, 'large')).toBe(18.3);
    expect(scaled(15.5, 'small')).toBeLessThan(15.5);
  });

  it('keeps the choice on the phone and applies it at once', async () => {
    await setTextSize('large');
    expect(textSize()).toBe('large');
    expect(scaled(16)).toBe(scaled(16, 'large'));
    expect(await AsyncStorage.getItem('dm.messenger.textSize')).toBe('large');
    // Anything else is ignored.
    await setTextSize('huge' as any);
    expect(textSize()).toBe('large');
  });

  it('reads the saved size when the app starts', async () => {
    await AsyncStorage.setItem('dm.messenger.textSize', 'small');
    let mod!: typeof import('../src/messenger/textSize');
    jest.isolateModules(() => {
      mod = require('../src/messenger/textSize');
    });
    expect(await mod.textSizeReady).toBe('small');
    expect(mod.textSize()).toBe('small');
  });
});

// A phone's folders in memory: path -> entries.
function fakeFs(tree: Record<string, {name: string; size?: number; dir?: boolean}[]>): FsLike {
  return {
    dirs: {CacheDir: '/cache', DocumentDir: '/docs'},
    lstat: jest.fn(async (path: string) => {
      const entries = tree[path];
      if (!entries) throw new Error('not found');
      return entries.map(e => ({
        path: `${path}/${e.name}`,
        size: String(e.size ?? 0),
        type: e.dir ? 'directory' : 'file',
      }));
    }) as FsLike['lstat'],
  };
}

describe('Storage', () => {
  it('adds up a folder and the folders inside it; a missing folder is 0', async () => {
    const fs = fakeFs({
      '/cache': [{name: 'a.jpg', size: 1000}, {name: 'open', dir: true}],
      '/cache/open': [{name: 'b.pdf', size: 500}],
    });
    expect(await folderBytes('/cache/', fs)).toEqual({bytes: 1500, partial: false});
    expect(await folderBytes('/nowhere', fs)).toEqual({bytes: 0, partial: false});
  });

  it('stops after so many entries and says the size is at least that', async () => {
    const fs = fakeFs({'/cache': Array.from({length: 10}, (_, i) => ({name: `f${i}`, size: 10}))});
    expect(await folderBytes('/cache', fs, 4)).toEqual({bytes: 40, partial: true});
  });

  it('counts chats, media without downloaded app updates, unsent files and stickers', async () => {
    const fs = fakeFs({
      '/cache': [
        {name: 'photo.jpg', size: 2_000},
        {name: 'updates', dir: true},
        {name: 'messenger-avatars', dir: true},
      ],
      '/cache/updates': [{name: 'durar.apk', size: 90_000_000}],
      '/cache/messenger-avatars': [{name: 'omar.jpg', size: 300}],
      '/docs': [{name: 'messenger-outbox', dir: true}],
      '/docs/messenger-outbox': [{name: 'clip.mp4', size: 7_000}],
      '/docs/stickers': [{name: 'me', dir: true}],
      '/docs/stickers/me': [{name: 's.webp', size: 40}],
    });
    const usage = await storageUsage(async () => ({bytes: 123_456, chats: 7}), fs);
    expect(usage).toEqual({
      chats: {bytes: 123_456, count: 7},
      media: {bytes: 2_300, partial: false},
      waiting: 7_000,
      stickers: 40,
    });
  });

  it('shows the rest when the chats cannot be counted', async () => {
    const fs = fakeFs({'/cache': [{name: 'a', size: 5}]});
    const usage = await storageUsage(async () => {
      throw new Error('busy');
    }, fs);
    expect(usage.chats).toEqual({bytes: 0, count: 0});
    expect(usage.media.bytes).toBe(5);
  });
});

describe('Notification settings', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it("opens Android's notification page for the app", async () => {
    const send = jest.spyOn(Linking, 'sendIntent').mockResolvedValue(undefined as never);
    const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined as never);
    await openNotificationSettings('android', 'com.example.app');
    expect(send).toHaveBeenCalledWith('android.settings.APP_NOTIFICATION_SETTINGS', [
      {key: 'android.provider.extra.APP_PACKAGE', value: 'com.example.app'},
    ]);
    expect(open).not.toHaveBeenCalled();
  });

  it("falls back to the app's page when that page can't open, and on iPhone", async () => {
    jest.spyOn(Linking, 'sendIntent').mockRejectedValue(new Error('no activity'));
    const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined as never);
    await openNotificationSettings('android', 'com.example.app');
    expect(open).toHaveBeenCalledTimes(1);
    await openNotificationSettings('ios', 'com.example.app');
    expect(open).toHaveBeenCalledTimes(2);
  });
});
