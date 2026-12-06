import {NativeModules, Platform} from 'react-native';
import {
  describeShared,
  handOver,
  normalizeShared,
  onHandOver,
  takeHandOver,
  takeShared,
} from '../src/messenger/share/inbox';

describe('share to Durar', () => {
  it('turns what the phone copied into files the composer can send', () => {
    expect(
      normalizeShared({
        files: [
          {path: '/data/user/0/com.dmworkspaceapp/cache/shared/a.jpg', name: 'IMG_1.jpg', mime: 'image/jpeg', size: 1200},
          {path: 'file:///var/mobile/Caches/shared/b.pdf', name: 'Quote.pdf', mime: 'application/pdf'},
          {name: 'no path'},
        ],
        text: '  https://dmgroup.sa  ',
      }),
    ).toEqual({
      files: [
        {uri: 'file:///data/user/0/com.dmworkspaceapp/cache/shared/a.jpg', name: 'IMG_1.jpg', mime: 'image/jpeg', size: 1200},
        {uri: 'file:///var/mobile/Caches/shared/b.pdf', name: 'Quote.pdf', mime: 'application/pdf', size: 0},
      ],
      text: 'https://dmgroup.sa',
    });
  });

  it('has nothing when nothing usable was shared', () => {
    expect(normalizeShared(null)).toBeNull();
    expect(normalizeShared({files: [], text: '   '})).toBeNull();
    expect(normalizeShared('x' as any)).toBeNull();
  });

  it('says what is being sent', () => {
    const f = (mime: string) => ({uri: 'file:///x', name: 'x', mime, size: 1});
    expect(describeShared({files: [f('image/jpeg'), f('image/png'), f('application/pdf')], text: ''})).toBe(
      '2 photos, 1 file',
    );
    expect(describeShared({files: [f('video/mp4')], text: 'see'})).toBe('1 video and a message');
    expect(describeShared({files: [], text: 'hello'})).toBe('hello');
  });

  it('gives the share to the chat that was picked, once', () => {
    const heard = jest.fn();
    const stop = onHandOver(heard);
    handOver('c1', {files: [], text: 'hi'});
    expect(heard).toHaveBeenCalledTimes(1);
    expect(takeHandOver('c2')).toBeNull();
    expect(takeHandOver('c1')).toEqual({files: [], text: 'hi'});
    expect(takeHandOver('c1')).toBeNull();
    stop();
  });

  it('does nothing on app builds without sharing', async () => {
    const before = Platform.OS;
    Object.defineProperty(Platform, 'OS', {value: 'android', configurable: true});
    const saved = NativeModules.DmCalls;
    NativeModules.DmCalls = {};
    await expect(takeShared()).resolves.toBeNull();
    NativeModules.DmCalls = {takeShared: jest.fn().mockResolvedValue({files: [], text: 'link'})};
    await expect(takeShared()).resolves.toEqual({files: [], text: 'link'});
    NativeModules.DmCalls = {takeShared: jest.fn().mockRejectedValue(new Error('x'))};
    await expect(takeShared()).resolves.toBeNull();
    NativeModules.DmCalls = saved;
    Object.defineProperty(Platform, 'OS', {value: before, configurable: true});
  });
});
