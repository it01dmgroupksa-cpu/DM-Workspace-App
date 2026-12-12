import {describe, expect, it} from '@jest/globals';
import {nextChoice, pollProblem, tally} from '../src/messenger/components/Poll';
import {preview} from '../src/messenger/format';
import type {Conversation, Message} from '../src/messenger/types';

const poll = (votes: {user: string; option: number}[], multiple = false): Message => ({
  id: 'm1',
  conversationId: 'c1',
  sender: 'a@x',
  kind: 'poll',
  body: 'Lunch?',
  createdAt: '2026-12-02T10:00:00Z',
  reactions: [],
  poll: {
    multiple,
    options: [
      {id: 0, text: 'Rice'},
      {id: 1, text: 'Pizza'},
    ],
    votes,
  },
});

describe('Messenger polls', () => {
  it('counts each option and each person once', () => {
    const t = tally(
      poll(
        [
          {user: 'a@x', option: 0},
          {user: 'b@x', option: 0},
          {user: 'b@x', option: 1},
        ],
        true,
      ),
    );
    expect(t.voters).toBe(2);
    expect(t.options.map(o => o.users)).toEqual([['a@x', 'b@x'], ['b@x']]);
  });

  it('a single-answer poll swaps the answer; tapping it again takes it back', () => {
    expect(nextChoice([], 1, false)).toEqual([1]);
    expect(nextChoice([0], 1, false)).toEqual([1]);
    expect(nextChoice([1], 1, false)).toEqual([]);
  });

  it('a multiple-answer poll toggles each option', () => {
    expect(nextChoice([1], 0, true)).toEqual([0, 1]);
    expect(nextChoice([0, 1], 0, true)).toEqual([1]);
  });

  it('checks the panel rules before sending', () => {
    expect(pollProblem('', ['a', 'b'])).toBe('Type the poll question.');
    expect(pollProblem('Q', ['a', ' '])).toBe('A poll needs at least 2 options.');
    expect(pollProblem('Q', ['Yes', 'yes'])).toBe('Each poll option must be different.');
    expect(pollProblem('Q', ['a', 'x'.repeat(101)])).toBe('A poll option is too long.');
    expect(pollProblem('Q', ['a', 'b', ''])).toBeNull();
  });

  it('shows a poll in the chat list', () => {
    const c = {
      id: 'c1',
      kind: 'direct',
      last: {id: 'm1', sender: 'me@x', kind: 'poll', body: 'Lunch?', at: '2026-12-02T10:00:00Z'},
    } as Conversation;
    expect(preview(c, 'me@x', new Map())).toBe('📊 Poll: Lunch?');
  });
});

describe('Poll votes sheet', () => {
  const {voteSections} = require('../src/messenger/components/PollVotesSheet');
  it('lists voters per option, me first then newest, with bars against the top option', () => {
    const m = poll([
      {user: 'a@x', option: 0, at: '2026-12-12T08:00:00Z'},
      {user: 'b@x', option: 0, at: '2026-12-12T09:00:00Z'},
      {user: 'me@x', option: 0, at: '2026-12-12T07:00:00Z'},
      {user: 'c@x', option: 1, at: '2026-12-12T09:30:00Z'},
    ] as any);
    const {sections, hidden, people} = voteSections(m, 'me@x');
    expect(hidden).toBe(false);
    expect(people).toBe(4);
    expect(sections[0].voters.map((v: any) => v.user)).toEqual(['me@x', 'b@x', 'a@x']);
    expect(sections[0].share).toBe(1);
    expect(sections[1].share).toBeCloseTo(1 / 3);
  });
  it('shows a member of an anonymous poll only the counts and their own vote', () => {
    const m = poll([
      {user: 'anonymous-1', option: 0},
      {user: 'me@x', option: 0},
      {user: 'anonymous-2', option: 1},
    ]);
    m.poll = {...m.poll!, anonymous: true, seeVoters: false};
    const {sections, hidden} = voteSections(m, 'me@x');
    expect(hidden).toBe(true);
    expect(sections.map((s: any) => s.count)).toEqual([2, 1]);
    expect(sections[0].voters.map((v: any) => v.user)).toEqual(['me@x']);
    expect(sections[1].voters).toEqual([]);
  });
});
