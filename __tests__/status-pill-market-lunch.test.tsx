import {describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create} from 'react-test-renderer';
import {Text, View} from 'react-native';
import {relay} from '../src/messenger/api';
import {useStatusPill} from '../src/messenger/components/StatusPill';
import {LOOK, type StaffStatus} from '../src/messenger/staffStatus';

jest.mock('../src/messenger/api', () => ({relay: jest.fn()}));
jest.mock('../src/messenger/location', () => ({
  currentFix: jest.fn(async () => ({location: {lat: 24.7, lng: 46.6}, geocoded: false})),
}));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

// Lunch out from the market (panel 2026-12-17): the strip looks like lunch and its button is Lunch in,
// which takes the salesman back to the market.
const status = (extra: Partial<StaffStatus>): StaffStatus => ({
  state: 'office',
  since: '2026-12-17T09:30:00Z',
  workSince: '2026-12-17T08:00:00Z',
  roles: {salesman: true, collector: false},
  allowed: [],
  reportsTo: null,
  last: null,
  ...extra,
});

function Strip() {
  const st = useStatusPill(true);
  return <View>{st.strip}</View>;
}
const texts = (r: ReturnType<typeof create>) =>
  r.root
    .findAllByType(Text)
    .map(x => [].concat(x.props.children).join(''))
    .filter(x => x && !/^[-\u{F0000}-\u{10FFFD}]+$/u.test(x));

describe('status pill: lunch from the market', () => {
  it('shows the lunch look with Lunch in, and the tap sends lunch_in', async () => {
    const mock = relay as unknown as jest.Mock<(...a: any[]) => Promise<any>>;
    mock.mockImplementation(async (op: string) =>
      op === 'status.get'
        ? {status: status({state: 'market_lunch', allowed: ['lunch_in']})}
        : {status: status({state: 'market', allowed: ['office_in', 'lunch_out', 'prayer_out']})},
    );
    let r!: ReturnType<typeof create>;
    await act(async () => {
      r = create(<Strip />);
    });
    const strip = r.root.findAll(x => x.type === View && [].concat(x.props.style).some((s: any) => s?.backgroundColor === LOOK.lunch.bg));
    expect(strip.length).toBeGreaterThan(0);
    expect(texts(r)).toEqual(expect.arrayContaining(['Lunch in']));
    expect(texts(r).some(x => x.startsWith('At lunch since'))).toBe(true);
    expect(texts(r).some(x => x.startsWith('In market since'))).toBe(true);

    const button = r.root.findAll(x => typeof x.props.onPress === 'function' && x.findAllByType(Text).some(t => t.props.children === 'Lunch in'))[0];
    await act(async () => {
      await button.props.onPress();
    });
    expect(mock).toHaveBeenCalledWith('status.tap', {action: 'lunch_in', location: {lat: 24.7, lng: 46.6}});
    // Back in the market: the strip shows the market look with Office in.
    expect(texts(r)).toEqual(expect.arrayContaining(['Office in']));
    await act(async () => {
      r.unmount();
    });
  });
});
