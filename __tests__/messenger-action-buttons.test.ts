import {dayRange, filledButton, logsText, sameDay, summarize, tapState} from '../src/messenger/actionButtons';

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

  it("fills my last tap only while it's from today", () => {
    const now = new Date(2026, 11, 9, 15, 30);
    const today = new Date(2026, 11, 9, 9, 2).toISOString();
    const yesterday = new Date(2026, 11, 8, 18, 0).toISOString();
    expect(filledButton({lastTap: {id: 'a', button: 'check_in', at: today}}, now)?.button).toBe('check_in');
    expect(filledButton({lastTap: {id: 'a', button: 'check_out', at: yesterday}}, now)).toBeNull();
    expect(filledButton({lastTap: null}, now)).toBeNull();
    expect(sameDay(undefined)).toBe(false);
  });

  it("a person's state comes from their last tap", () => {
    expect(tapState(undefined)).toBe('none');
    expect(tapState(tap('a', 'check_in', 'x'))).toBe('in');
    expect(tapState(tap('a', 'prayer_out', 'x'))).toBe('prayer');
    expect(tapState(tap('a', 'prayer_in', 'x'))).toBe('in');
    expect(tapState(tap('a', 'check_out', 'x'))).toBe('out');
  });

  it('summarizes members, including someone who tapped and left, with counts', () => {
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
      ['kavya', 'none', 0],
      ['sameer', 'out', 2],
    ]);
    expect(counts).toEqual({in: 1, prayer: 1, out: 1, none: 1});
  });

  it('copies as a tab-separated table for Excel', () => {
    const text = logsText({taps: [tap('arjun', 'check_in', new Date(2026, 11, 9, 8, 47).toISOString(), 'Check in')]}, u => u.toUpperCase());
    expect(text.split('\n')).toEqual(['Time\tPerson\tButton', '08:47\tARJUN\tCheck in']);
  });
});
