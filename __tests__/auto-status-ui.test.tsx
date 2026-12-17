import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create} from 'react-test-renderer';
import {Alert, Text, View} from 'react-native';

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('../src/messenger/api', () => ({relay: jest.fn()}));
jest.mock('../src/messenger/location', () => ({currentFix: jest.fn()}));
jest.mock('../src/messenger/statusNotifications', () => ({onStatusChanged: jest.fn(() => () => {})}));
jest.mock('../src/messenger/autoStatus', () => ({
  autoStatusSupported: jest.fn(() => true),
  applyAutoView: jest.fn(async () => {}),
  flushAutoQueue: jest.fn(async () => null),
  autoQueueSize: jest.fn(async () => 0),
  onAutoQueueChange: jest.fn(() => () => {}),
  setAutoConsent: jest.fn(),
  backgroundPermission: jest.fn(async () => 'granted'),
  requestBackgroundPermission: jest.fn(async () => 'granted'),
}));

import {relay} from '../src/messenger/api';
import * as auto from '../src/messenger/autoStatus';
import {useStatusPill} from '../src/messenger/components/StatusPill';
import {BACK, LOOK, lookOf, type StaffStatus} from '../src/messenger/staffStatus';

// The automatic status in the pill: lunch from the market looks like lunch, an automatic change
// offers "Not right" (and the lunch question), the consent screen asks for the background permission
// before telling the panel, and old app builds see nothing new.
const relayMock = relay as unknown as jest.Mock<(...a: any[]) => Promise<any>>;
const mocked = auto as unknown as Record<string, jest.Mock<(...a: any[]) => any>>;

const AUTO_ON: auto.AutoView & {available: true} = {
  available: true,
  consentVersion: 'v1',
  consented: true,
  tracking: true,
  since: '2026-12-17T05:02:00.000Z',
  zones: [],
  dwell: {out: 300, in: 180},
};
const base = (extra: Partial<StaffStatus> = {}): StaffStatus => ({
  state: 'office',
  since: null,
  workSince: null,
  roles: {salesman: true, collector: false},
  allowed: ['market_out', 'lunch_out', 'break_out', 'prayer_out'],
  reportsTo: null,
  last: null,
  lastAuto: null,
  auto: {...AUTO_ON},
  ...extra,
});

function Host() {
  const st = useStatusPill(true);
  return (
    <View>
      {st.pill}
      {st.strip}
      {st.overlay}
    </View>
  );
}
const texts = (r: ReturnType<typeof create>) =>
  r.root
    .findAllByType(Text)
    .map(x => [].concat(x.props.children).join(''))
    .filter(x => x && !/^[-\u{F0000}-\u{10FFFD}]+$/u.test(x));
const hasText = (x: any, label: string) =>
  x.findAll((y: any) => y.type === Text && [].concat(y.props.children).join('') === label).length > 0;
const button = (r: ReturnType<typeof create>, label: string) =>
  r.root.findAll(x => typeof x.props.onPress === 'function' && hasText(x, label))[0];
// Unmounted after each test: the pill's 5-minute re-read interval would keep Jest alive.
const mounted: ReturnType<typeof create>[] = [];
async function render(status: StaffStatus) {
  relayMock.mockImplementation(async () => ({status}));
  let r!: ReturnType<typeof create>;
  await act(async () => {
    r = create(<Host />);
  });
  mounted.push(r);
  await act(async () => {});
  return r;
}
async function press(r: ReturnType<typeof create>, label: string) {
  const b = button(r, label);
  if (!b) throw new Error(`no button "${label}" in: ${texts(r).join(' | ')}`);
  await act(async () => {
    b.props.onPress();
  });
  await act(async () => {});
}

// The first render loads the icon fonts and the whole pill: slow on a small machine.
jest.setTimeout(30000);

// Opens the pill's sheet (the "Automatic status" row lives there).
async function openSheet(r: ReturnType<typeof create>) {
  const pill = r.root.findAll(
    x => typeof x.props.onPress === 'function' && String(x.props.accessibilityLabel || '').startsWith('Your status'),
  )[0];
  await act(async () => {
    pill.props.onPress();
  });
}

// On iPhone the consent screen opens once the sheet has slid away (a timer stands in for onDismiss here).
async function openConsent(r: ReturnType<typeof create>, row: string) {
  await press(r, row);
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 750));
  });
}

beforeEach(() => {
  relayMock.mockReset();
  mocked.backgroundPermission.mockResolvedValue('granted');
  mocked.autoStatusSupported.mockReturnValue(true);
  mocked.applyAutoView.mockClear();
  mocked.setAutoConsent.mockReset();
  mocked.requestBackgroundPermission.mockReset();
  mocked.autoQueueSize.mockResolvedValue(0);
});

afterEach(async () => {
  for (const r of mounted.splice(0)) await act(async () => r.unmount());
});

describe('automatic status UI', () => {
  it('shows lunch from the market as lunch, with Lunch in as the way back', async () => {
    expect(lookOf('market_lunch')).toEqual(LOOK.lunch);
    expect(lookOf('collection_lunch')).toEqual(LOOK.lunch);
    expect(BACK.market_lunch).toBe('lunch_in');
    expect(BACK.collection_lunch).toBe('lunch_in');
    const r = await render(
      base({state: 'market_lunch', since: '2026-12-17T08:34:00.000Z', workSince: '2026-12-17T06:42:00.000Z', allowed: ['lunch_in']}),
    );
    const all = texts(r);
    expect(all.some(x => x.startsWith('At lunch since'))).toBe(true);
    expect(all.some(x => x.startsWith('In market since'))).toBe(true);
    expect(button(r, 'Lunch in')).toBeTruthy();
  });

  it('matches geofencing to the status the panel sent', async () => {
    const status = base();
    await render(status);
    expect(mocked.applyAutoView).toHaveBeenCalledWith(status.auto);
  });

  it('an automatic Market out shows "automatic" and Not right takes it back on the panel', async () => {
    const status = base({
      state: 'market',
      since: '2026-12-17T06:42:00.000Z',
      allowed: ['office_in', 'lunch_out', 'prayer_out'],
      lastAuto: {batchId: '11111111-1111-4111-8111-111111111111', action: 'market_out', at: '2026-12-17T06:42:00.000Z', reason: 'left_office'},
    });
    const r = await render(status);
    const all = texts(r);
    expect(all.some(x => /^In market since .* · automatic$/.test(x))).toBe(true);
    expect(all).toContain('Office in happens by itself when you reach any office');
    expect(all).toContain('You left the office.');
    relayMock.mockImplementation(async () => ({status: base()}));
    await press(r, 'Not right');
    expect(relayMock).toHaveBeenCalledWith('status.reject', {batchId: '11111111-1111-4111-8111-111111111111'});
  });

  it("shows the server's message when Not right fails", async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const r = await render(
      base({
        state: 'break',
        since: '2026-12-17T07:15:00.000Z',
        allowed: ['break_in'],
        lastAuto: {batchId: '22222222-2222-4222-8222-222222222222', action: 'break_out', at: '2026-12-17T07:15:00.000Z', reason: 'left_office'},
      }),
    );
    expect(button(r, 'Work errand')).toBeTruthy();
    relayMock.mockRejectedValue(new Error('Something newer happened since.'));
    await press(r, 'Not right');
    expect(alert).toHaveBeenCalledWith('Not right', 'Something newer happened since.');
    alert.mockRestore();
  });

  it('asks about lunch at home: Yes, at lunch answers the panel', async () => {
    const r = await render(
      base({
        state: 'market_lunch',
        since: '2026-12-17T08:34:00.000Z',
        allowed: ['lunch_in'],
        lastAuto: {batchId: '33333333-3333-4333-8333-333333333333', action: 'lunch_out', at: '2026-12-17T08:34:00.000Z', reason: 'home_lunch'},
      }),
    );
    expect(texts(r)).toContain('Are you at lunch?');
    expect(button(r, "No, I'm working")).toBeTruthy();
    await press(r, 'Yes, at lunch');
    expect(relayMock).toHaveBeenCalledWith('status.answer', {batchId: '33333333-3333-4333-8333-333333333333', answer: 'yes'});
    expect(texts(r)).not.toContain('Are you at lunch?');
  });

  it('consent: Accept asks for the background permission first, then tells the panel', async () => {
    const order: string[] = [];
    mocked.requestBackgroundPermission.mockImplementation(async () => {
      order.push('permission');
      return 'granted';
    });
    mocked.setAutoConsent.mockImplementation(async () => {
      order.push('consent');
      return base();
    });
    const r = await render(base({auto: {...AUTO_ON, consented: false, tracking: false}}));
    await openSheet(r);
    await openConsent(r, 'Off · tap to turn on');
    // Nothing is asked until the person agrees and taps Accept.
    expect(mocked.requestBackgroundPermission).not.toHaveBeenCalled();
    await act(async () => {
      r.root.findByProps({testID: 'sa-agree'}).props.onPress();
    });
    await press(r, 'Accept and continue');
    expect(order).toEqual(['permission', 'consent']);
    expect(mocked.setAutoConsent).toHaveBeenCalledWith(true, 'v1');
  });

  it('consent without "all the time" explains Settings and does not turn it on', async () => {
    mocked.requestBackgroundPermission.mockResolvedValue('foreground-only');
    const r = await render(base({auto: {...AUTO_ON, consented: false, tracking: false}}));
    await openSheet(r);
    await openConsent(r, 'Off · tap to turn on');
    await act(async () => {
      r.root.findByProps({testID: 'sa-agree'}).props.onPress();
    });
    await press(r, 'Accept and continue');
    expect(button(r, 'Open settings')).toBeTruthy();
    expect(mocked.setAutoConsent).not.toHaveBeenCalled();
  });

  it('says when the phone took the location permission back, and opens on the Settings step', async () => {
    mocked.backgroundPermission.mockResolvedValue('foreground-only');
    const r = await render(base());
    await openSheet(r);
    await act(async () => {});
    expect(texts(r)).toContain('Needs location permission · tap to fix');
    expect(texts(r)).not.toContain('On · working now');
    await openConsent(r, 'Needs location permission · tap to fix');
    expect(button(r, 'Open settings')).toBeTruthy();
  });

  it('shows how many zone changes wait to be sent', async () => {
    mocked.autoQueueSize.mockResolvedValue(3);
    const r = await render(base());
    await openSheet(r);
    expect(texts(r)).toContain('On · working now');
    expect(texts(r)).toContain('3 changes saved on this phone');
  });

  it('older app builds (no geofencing module) see nothing new', async () => {
    mocked.autoStatusSupported.mockReturnValue(false);
    const r = await render(
      base({
        state: 'market',
        since: '2026-12-17T06:42:00.000Z',
        allowed: ['office_in'],
        lastAuto: {batchId: '44444444-4444-4444-8444-444444444444', action: 'market_out', at: '2026-12-17T06:42:00.000Z', reason: 'left_office'},
      }),
    );
    const all = texts(r);
    expect(all.some(x => x.includes('automatic'))).toBe(false);
    expect(button(r, 'Not right')).toBeUndefined();
    expect(r.root.findAll(x => x.props.testID === 'sa-row')).toHaveLength(0);
  });
});
