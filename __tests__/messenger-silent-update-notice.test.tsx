import {describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import {Text} from 'react-native';

let mockState: any = {isUpdatePending: false};
jest.mock('expo-updates', () => ({
  useUpdates: () => mockState,
  isEnabled: true,
  checkForUpdateAsync: jest.fn(),
  fetchUpdateAsync: jest.fn(),
  reloadAsync: jest.fn(),
}));

import {makeUpdateChecker, RECHECK_MS, SilentUpdateNotice} from '../src/messenger/components/SilentUpdateNotice';

const api = () => ({
  isEnabled: true,
  checkForUpdateAsync: jest.fn(async () => ({isAvailable: true})),
  fetchUpdateAsync: jest.fn(async () => ({}) as unknown),
  reloadAsync: jest.fn(async () => {}),
});
const texts = (r: ReactTestRenderer) =>
  r.root.findAllByType(Text).map(t => [t.props.children].flat().join(''));
const press = async (r: ReactTestRenderer, label: string) => {
  const button = r.root.findAll(
    n =>
      typeof n.props.onPress === 'function' &&
      n.findAllByType(Text).some(t => [t.props.children].flat().join('') === label),
  )[0];
  await act(async () => button.props.onPress());
};
async function render(a = api()) {
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(<SilentUpdateNotice api={a} />);
  });
  return r;
}

describe('silent update notice', () => {
  it('shows nothing until an update has downloaded', async () => {
    mockState = {isUpdatePending: false};
    expect(texts(await render())).toEqual([]);
  });

  it('tells people to close, remove from recents and reopen', async () => {
    mockState = {isUpdatePending: true, downloadedUpdate: {updateId: 'u1'}};
    const all = texts(await render()).join('\n');
    expect(all).toContain('New update downloaded');
    expect(all).toContain('Remove it from recent apps');
    expect(all).toContain('repeat once or twice');
  });

  it('says which update is waiting when the update carries its number', async () => {
    mockState = {
      isUpdatePending: true,
      downloadedUpdate: {updateId: 'u9', manifest: {extra: {expoClient: {extra: {updateNumber: 9999}}}}},
    };
    expect(texts(await render()).join('\n')).toMatch(/Update 9999 \(you have update \d+\)/);
    mockState = {isUpdatePending: true, downloadedUpdate: {updateId: 'u10', manifest: {extra: {}}}};
    expect(texts(await render()).join('\n')).not.toContain('Update ');
  });

  it('OK hides it', async () => {
    mockState = {isUpdatePending: true, downloadedUpdate: {updateId: 'u2'}};
    const r = await render();
    await press(r, 'OK');
    expect(texts(r)).toEqual([]);
  });

  it('Restart now reloads the app', async () => {
    mockState = {isUpdatePending: true, downloadedUpdate: {updateId: 'u3'}};
    const a = api();
    const r = await render(a);
    await press(r, 'Restart now');
    expect(a.reloadAsync).toHaveBeenCalled();
  });

  it('checks for updates at most every 15 minutes and downloads one found', async () => {
    let now = 1_000_000;
    const a = api();
    const check = makeUpdateChecker(a, () => now);
    await check();
    await check();
    expect(a.checkForUpdateAsync).toHaveBeenCalledTimes(1);
    expect(a.fetchUpdateAsync).toHaveBeenCalledTimes(1);
    now += RECHECK_MS;
    await check();
    expect(a.checkForUpdateAsync).toHaveBeenCalledTimes(2);
  });

  it('does nothing in development builds and survives a failed check', async () => {
    const off = {...api(), isEnabled: false};
    await makeUpdateChecker(off)();
    expect(off.checkForUpdateAsync).not.toHaveBeenCalled();
    const bad = api();
    bad.checkForUpdateAsync.mockRejectedValueOnce(new Error('offline'));
    await expect(makeUpdateChecker(bad)()).resolves.toBeUndefined();
  });
});
