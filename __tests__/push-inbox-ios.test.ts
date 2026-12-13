import {describe, expect, it, jest} from '@jest/globals';

// On an iPhone the kept chat pushes come from the notification extension through DmCallKit
// (PushInbox.swift); nativeCalls hands them out the same way as on Android.
const mockKit = {
  pushInbox: jest.fn(async () => ['{"type":"message"}'] as string[] | null),
  dropPushInbox: jest.fn(),
  clearPushInbox: jest.fn(),
};
jest.mock('../src/messenger/callKit', () => ({callKit: mockKit}));

import {Platform} from 'react-native';

// nativeCalls reads Platform.OS on each call.
function load(os: 'ios' | 'android') {
  Object.defineProperty(Platform, 'OS', {get: () => os, configurable: true});
  expect(Platform.OS).toBe(os);
  return require('../src/messenger/nativeCalls').nativeCalls as typeof import('../src/messenger/nativeCalls').nativeCalls;
}

describe('kept chat pushes on an iPhone', () => {
  it('reads, forgets and empties them through the iPhone module', async () => {
    const calls = load('ios');
    expect(await calls.pushInbox()).toEqual(['{"type":"message"}']);
    calls.dropPushInbox(['m1']);
    expect(mockKit.dropPushInbox).toHaveBeenCalledWith(['m1']);
    calls.signedOut();
    expect(mockKit.clearPushInbox).toHaveBeenCalled();
  });

  it('an Android phone without the native module has none and asks the iPhone module nothing', async () => {
    jest.clearAllMocks();
    const calls = load('android');
    expect(await calls.pushInbox()).toBeNull();
    calls.dropPushInbox(['m1']);
    calls.signedOut();
    expect(mockKit.pushInbox).not.toHaveBeenCalled();
    expect(mockKit.dropPushInbox).not.toHaveBeenCalled();
    expect(mockKit.clearPushInbox).not.toHaveBeenCalled();
  });
});
