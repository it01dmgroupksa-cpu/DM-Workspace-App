import {dayRange, dayState, logsText, myState, refusal, stateLine, summarize} from '../src/messenger/actionButtons';

jest.mock('../src/messenger/api', () => ({relay: jest.fn()}));

const tap = (user: string, button: string, at: string, label = button) => ({id: user + at, user, button, label, at});

describe('group action buttons', () => {
  it('the day range is the local midnight to the next midnight, offset by days', () => {
    const now = new Date(2026, 11, 9, 15, 30);
    const {from, to} = dayRange(0, now);
    expect([from.getFullYear(), from.getMonth(), from.getDate(), from.getHours(), from.getMinutes()]).toEqual([2026, 11, 9, 0, 0]);
    expect(to.getDate()).toBe(10);
    expect(dayRange(-1, now).from.getDate()).toBe(8);
  });

  it('where I am: from my last tap, and nothing once it is over 16 hours old', () => {
    const now = new Date(2026, 11, 9, 15, 30);
    const mine = (button: string, hoursAgo: number) => ({id: 'a', button, at: new Date(now.getTime() - hoursAgo * 3600_000).toISOString()});
    expect(myState(null, now)).toBe('in'); // already in the office
    expect(myState(mine('check_in', 6), now)).toBe('in');
    expect(myState(mine('prayer_out', 0.2), now)).toBe('prayer');
    expect(myState(mine('prayer_in', 1), now)).toBe('in');
    expect(myState(mine('check_out', 1), now)).toBe('out');
    expect(myState(mine('check_out', 17), now)).toBe('in');
    expect(stateLine(mine('check_out', 17), now)?.text).toBe('In office');
    expect(stateLine(mine('check_in', 1), now)?.text).toMatch(/^In office since \d\d:\d\d$/);
    expect(stateLine(mine('prayer_out', 0.1), now)?.text).toMatch(/^At prayer since/);
    expect(stateLine(mine('check_out', 0.1), now)?.text).toMatch(/^Checked out at/);
    expect(stateLine(null, now)).toEqual({state: 'in', text: 'In office'});
    expect(dayState({button: 'prayer_in'})).toBe('in');
  });

  it('only the next step is allowed: no check out or in twice, no prayer out or in twice', () => {
    const allowed = (state: Parameters<typeof refusal>[1]) =>
      ['check_out', 'check_in', 'prayer_out', 'prayer_in'].filter(b => !refusal(b, state));
    expect(allowed('in')).toEqual(['check_out', 'prayer_out']);
    expect(allowed('prayer')).toEqual(['prayer_in']);
    expect(allowed('out')).toEqual(['check_in']);
    expect(refusal('check_in', 'in')).toBe("You're already in the office.");
    expect(refusal('check_out', 'out')).toBe("You've already checked out.");
    expect(refusal('check_out', 'prayer')).toBe('Tap Prayer in first, then Check out.');
  });

  it('logs list only the people who tapped, with counts, and no "not in yet"', () => {
    const logs = {
      members: ['arjun', 'priya', 'kavya'],
      taps: [
        tap('arjun', 'check_in', '2026-12-09T03:17:00Z'),
        tap('priya', 'check_in', '2026-12-09T03:25:00Z'),
        tap('arjun', 'prayer_out', '2026-12-09T06:44:00Z'),
        tap('sameer', 'check_in', '2026-12-09T02:00:00Z'),
        tap('sameer', 'check_out', '2026-12-09T06:32:00Z'),
      ],
    };
    const {rows, counts} = summarize(logs);
    expect(rows.map(r => [r.user, r.state, r.taps.length])).toEqual([
      ['arjun', 'prayer', 2],
      ['priya', 'in', 1],
      ['sameer', 'out', 2],
    ]);
    expect(counts).toEqual({in: 1, prayer: 1, out: 1});
  });

  it('copies as a tab-separated table for Excel', () => {
    const text = logsText({taps: [tap('arjun', 'check_in', new Date(2026, 11, 9, 8, 47).toISOString(), 'Check in')]}, u => u.toUpperCase());
    expect(text.split('\n')).toEqual(['Time\tPerson\tButton', '08:47\tARJUN\tCheck in']);
  });
});
