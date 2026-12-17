import {beforeEach, describe, expect, it, jest} from '@jest/globals';
import {AppState, Platform} from 'react-native';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {relay} from '../src/messenger/api';
import {handleStatusPush} from '../src/messenger/autoStatus';
import {
  flushStatusActions,
  handleStatusAction,
  handleStatusReceived,
  onStatusChanged,
  setupStatusNotifications,
  statusPresentation,
} from '../src/messenger/statusNotifications';
import {autoSeen} from '../src/messenger/autoSeen';

jest.mock('../src/messenger/api', () => ({relay: jest.fn()}));
jest.mock('../src/messenger/i18n', () => ({t: (key: string) => key}));
jest.mock('../src/messenger/autoStatus', () => ({handleStatusPush: jest.fn()}));
const mockSession: {current: any} = {current: null};
jest.mock('../src/messenger/session', () => ({
  currentSession: () => mockSession.current,
  sessionReady: async () => mockSession.current,
  loadSavedSession: async () => mockSession.current,
  sessionKnown: () => true,
  onBeforeSignOut: () => () => {},
}));

const relayMock = relay as unknown as jest.Mock<any>;
const pushMock = handleStatusPush as unknown as jest.Mock<any>;
const channel = Notifications.setNotificationChannelAsync as unknown as jest.Mock<any>;
const category = Notifications.setNotificationCategoryAsync as unknown as jest.Mock<any>;
const dismiss = Notifications.dismissNotificationAsync as unknown as jest.Mock<any>;
// The shared mock (jest.setup.js) lacks LOW.
(Notifications as any).AndroidImportance.LOW = 2;

const ME = {sid: 's', user: 'user@example.com', signedInAt: 0};
const BATCH = '7d0f3c1e-5b8a-4c2d-9e6f-1a2b3c4d5e6f';
let n = 0;
// A tap on an automatic status notice.
function tap(action: string, data: any = {}) {
  n += 1;
  return {
    actionIdentifier: action,
    notification: {
      date: Date.now(),
      request: {
        identifier: `status-${n}`,
        content: {title: 'Break out', body: 'You left the office', data: {type: 'status-auto', batchId: BATCH, ...data}},
        trigger: null,
      },
    },
  } as any;
}
const queue = async () =>
  JSON.parse((await AsyncStorage.getItem('messenger.statusActions')) || '[]');
const status = {state: 'office'};

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  mockSession.current = ME;
  (AppState as any).currentState = 'background';
  dismiss.mockResolvedValue(undefined);
  relayMock.mockResolvedValue({status});
});

describe('setup', () => {
  it('makes a quiet Android channel and the three button sets', async () => {
    const os = Platform.OS;
    (Platform as any).OS = 'android';
    try {
      await setupStatusNotifications();
    } finally {
      (Platform as any).OS = os;
    }
    expect(channel).toHaveBeenCalledWith('status', {
      name: 'sa.channel',
      importance: 2,
      sound: null,
      vibrationPattern: null,
      enableVibrate: false,
      showBadge: false,
    });
    const sets = Object.fromEntries(
      category.mock.calls.map((c: any) => [c[0], c[1].map((a: any) => [a.identifier, a.buttonTitle])]),
    );
    expect(sets).toEqual({
      'status-auto': [['status-not-right', 'sa.btn.not.right'], ['status-ok', 'sa.btn.ok']],
      'status-lunch': [['status-not-right', 'sa.btn.lunch.no'], ['status-yes', 'sa.btn.lunch.yes']],
      'status-break': [['status-errand', 'sa.btn.errand'], ['status-yes', 'sa.btn.break.yes']],
    });
    for (const c of category.mock.calls as any[])
      for (const a of c[1]) expect(a.options.opensAppToForeground).toBe(false);
  });

  it('never throws, so push registration still goes on', async () => {
    category.mockRejectedValueOnce(new Error('no module'));
    await expect(setupStatusNotifications()).resolves.toBeUndefined();
  });

  it('shows notices quietly in the open app and silent pushes not at all', () => {
    expect(statusPresentation({type: 'status-auto', batchId: BATCH})).toMatchObject({
      shouldShowBanner: true,
      shouldPlaySound: false,
    });
    expect(statusPresentation({type: 'status-on'})?.shouldPlaySound).toBe(false);
    for (const type of ['status-track', 'status-wake'])
      expect(statusPresentation({type})).toEqual({
        shouldShowBanner: false,
        shouldShowList: false,
        shouldPlaySound: false,
        shouldSetBadge: false,
      });
    expect(statusPresentation({type: 'message'})).toBeNull();
    expect(statusPresentation(undefined)).toBeNull();
  });
});

describe('the buttons', () => {
  it('Not right takes the automatic change back', async () => {
    const heard = jest.fn();
    const stop = onStatusChanged(heard);
    expect(await handleStatusAction(tap('status-not-right'))).toBe(true);
    stop();
    expect(relayMock).toHaveBeenCalledWith('status.reject', {batchId: BATCH});
    expect(dismiss).toHaveBeenCalledWith(`status-${n}`);
    expect(heard).toHaveBeenCalledWith(status);
    expect(await queue()).toEqual([]);
  });

  it('Work errand and Yes answer the panel', async () => {
    await handleStatusAction(tap('status-errand'));
    await handleStatusAction(tap('status-yes'));
    expect(relayMock.mock.calls).toEqual([
      ['status.answer', {batchId: BATCH, answer: 'errand'}],
      ['status.answer', {batchId: BATCH, answer: 'yes'}],
    ]);
  });

  it('OK only dismisses the notice', async () => {
    expect(await handleStatusAction(tap('status-ok'))).toBe(true);
    expect(relayMock).not.toHaveBeenCalled();
    expect(dismiss).toHaveBeenCalledWith(`status-${n}`);
  });

  it('leaves other taps alone: the body, other notifications, no batch', async () => {
    expect(await handleStatusAction(tap(Notifications.DEFAULT_ACTION_IDENTIFIER))).toBe(false);
    expect(await handleStatusAction(tap('status-yes', {type: 'message'}))).toBe(false);
    expect(await handleStatusAction(tap('status-yes', {batchId: undefined}))).toBe(false);
    expect(relayMock).not.toHaveBeenCalled();
    expect(dismiss).not.toHaveBeenCalled();
  });

  it('sends the same tap once, also after a restart', async () => {
    const response = tap('status-not-right');
    await Promise.all([handleStatusAction(response), handleStatusAction(response)]);
    expect(relayMock).toHaveBeenCalledTimes(1);
    relayMock.mockClear();
    // A fresh start (getLastNotificationResponse hands the same tap back).
    let again: Promise<boolean> | undefined;
    let freshRelay: jest.Mock<any> | undefined;
    jest.isolateModules(() => {
      // The same phone storage across the restart.
      jest.doMock('@react-native-async-storage/async-storage', () => ({
        __esModule: true,
        default: AsyncStorage,
      }));
      freshRelay = require('../src/messenger/api').relay;
      again = require('../src/messenger/statusNotifications').handleStatusAction(response);
    });
    expect(await again).toBe(true);
    expect(freshRelay).not.toHaveBeenCalled();
    expect(relayMock).not.toHaveBeenCalled();
  });
});

describe('the waiting queue', () => {
  it('keeps a tap made before the session is known and sends it later', async () => {
    mockSession.current = null;
    await handleStatusAction(tap('status-yes'));
    expect(relayMock).not.toHaveBeenCalled();
    expect(await queue()).toMatchObject([{op: 'status.answer', batchId: BATCH, answer: 'yes'}]);
    expect(dismiss).toHaveBeenCalled();
    mockSession.current = ME;
    await flushStatusActions();
    expect(relayMock).toHaveBeenCalledWith('status.answer', {batchId: BATCH, answer: 'yes'});
    expect(await queue()).toEqual([]);
  });

  it('keeps it while offline, then sends it', async () => {
    relayMock.mockRejectedValueOnce(Object.assign(new Error('Network request failed'), {status: 0}));
    await handleStatusAction(tap('status-not-right'));
    expect(await queue()).toHaveLength(1);
    await flushStatusActions();
    expect(relayMock).toHaveBeenCalledTimes(2);
    expect(await queue()).toEqual([]);
  });

  it('drops a Not right the panel refuses with 409 (something newer happened)', async () => {
    relayMock.mockRejectedValueOnce(Object.assign(new Error('Already changed'), {status: 409}));
    await handleStatusAction(tap('status-not-right'));
    expect(await queue()).toEqual([]);
    await flushStatusActions();
    expect(relayMock).toHaveBeenCalledTimes(1);
  });

  it("never sends someone else's waiting tap", async () => {
    relayMock.mockRejectedValueOnce(Object.assign(new Error('Network request failed'), {status: 0}));
    await handleStatusAction(tap('status-yes'));
    mockSession.current = {...ME, user: 'other@example.com'};
    await flushStatusActions();
    expect(relayMock).toHaveBeenCalledTimes(1);
    expect(await queue()).toEqual([]);
  });
});

describe('status pushes in the running app', () => {
  it('passes tracking pushes to autoStatus and refreshes the pill', async () => {
    const heard = jest.fn();
    const stop = onStatusChanged(heard);
    for (const type of ['status-track', 'status-wake', 'status-on'])
      await handleStatusReceived({type, on: true});
    await handleStatusReceived({type: 'status-auto', batchId: BATCH});
    await handleStatusReceived({type: 'message'});
    stop();
    expect(pushMock.mock.calls.map((c: any) => c[0].type)).toEqual([
      'status-track',
      'status-wake',
      'status-on',
    ]);
    expect(heard).toHaveBeenCalledTimes(4);
    expect(heard).toHaveBeenCalledWith(null);
  });
});

describe('the pill after an answer from the notice', () => {
  it("doesn't ask again: the batch is marked answered for the pill's card", async () => {
    const yes = '1b2c3d4e-0000-4000-8000-00000000000a';
    const ok = '1b2c3d4e-0000-4000-8000-00000000000b';
    await handleStatusAction(tap('status-yes', {batchId: yes}));
    await handleStatusAction(tap('status-ok', {batchId: ok}));
    expect(autoSeen(yes)).toBe(true);
    expect(autoSeen(ok)).toBe(true);
  });
});
