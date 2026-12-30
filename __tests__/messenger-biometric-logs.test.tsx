import {beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create} from 'react-test-renderer';
import {Text} from 'react-native';

const mockRelay = jest.fn<(action: string, data: any) => Promise<any>>();
jest.mock('../src/messenger/api', () => ({relay: (action: string, data: any) => mockRelay(action, data)}));
jest.mock('react-native-safe-area-context', () => ({useSafeAreaInsets: () => ({top: 0, bottom: 0, left: 0, right: 0})}));

import {BiometricLogs} from '../src/messenger/components/BiometricLogs';
import {byPerson, punchesText, saudiDate, saudiTime, type Punch} from '../src/messenger/biometricLogs';

// The first render loads React Native's list, which is slow on a cold cache.
jest.setTimeout(60000);

const PUNCHES: Punch[] = [
  {id: '1', employee: '100446', name: 'Mohammad Firoz', direction: 'IN', at: '2026-12-28T09:14:31.000Z'},
  {id: '2', employee: '200250', name: 'Safa Sayyad', direction: 'IN', at: '2026-12-28T09:32:20.000Z'},
  {id: '3', employee: '100446', name: 'Mohammad Firoz', direction: 'OUT', at: '2026-12-28T13:00:44.000Z'},
];
const texts = (r: ReturnType<typeof create>) => r.root.findAllByType(Text).map(x => [].concat(x.props.children).join(''));
const show = async () => {
  let r!: ReturnType<typeof create>;
  await act(async () => {
    r = create(<BiometricLogs visible conversationId="g1" title="India Office" onClose={() => {}} />);
  });
  return r;
};
const press = (r: ReturnType<typeof create>, label: string) =>
  act(async () => r.root.findAll(x => typeof x.props.onPress === 'function' && x.props.accessibilityLabel === label)[0].props.onPress());

beforeEach(() => {
  mockRelay.mockReset();
});

describe('biometric logs', () => {
  it('uses the Saudi day and Saudi times, wherever the phone is', () => {
    expect(saudiDate(0, new Date('2026-12-28T21:30:00Z'))).toBe('2026-12-29');
    expect(saudiDate(-1, new Date('2026-12-28T20:30:00Z'))).toBe('2026-12-27');
    expect(saudiTime('2026-12-28T13:00:44.000Z')).toBe('16:00');
  });
  it('groups punches by person and copies a table', () => {
    expect(byPerson(PUNCHES).map(p => [p.name, p.punches.length])).toEqual([['Mohammad Firoz', 2], ['Safa Sayyad', 1]]);
    expect(punchesText({date: '2026-12-28', punches: PUNCHES, lastPunch: null}).split('\n')[3]).toBe('2026-12-28\t16:00\t100446\tMohammad Firoz\tOUT');
  });
  it('shows today, then the day before', async () => {
    mockRelay.mockImplementation(async (_action, data) => ({date: data.date, punches: PUNCHES, lastPunch: null}));
    const r = await show();
    expect(mockRelay).toHaveBeenLastCalledWith('actions.biometric', {conversationId: 'g1', date: saudiDate(0)});
    expect(texts(r)).toEqual(expect.arrayContaining(['Mohammad Firoz', 'In 12:14', 'Out 16:00', 'Safa Sayyad', '2', '3']));
    await press(r, 'Previous day');
    expect(mockRelay).toHaveBeenLastCalledWith('actions.biometric', {conversationId: 'g1', date: saudiDate(-1)});
  });
  it("says why when Royal ERP doesn't answer, and when nobody punched", async () => {
    mockRelay.mockRejectedValueOnce(new Error('Royal ERP did not answer. Try again in a minute.'));
    expect(texts(await show())).toContain('Royal ERP did not answer. Try again in a minute.');
    mockRelay.mockResolvedValueOnce({date: '2026-12-28', punches: [], lastPunch: null});
    expect(texts(await show())).toContain('No punches this day.');
  });
});
