import {describe, expect, it, jest} from '@jest/globals';
import {
  outgoingEnd,
  ringingFor,
  stillRinging,
  waitingAfter,
  type Waiting,
} from '../src/messenger/callWaiting';
import type {Call} from '../src/messenger/types';

// Call waiting: someone calls while I'm on a call. The prompt used to be a pop-up that
// stayed after the second caller hung up, and its "End call & answer" then ended my call
// and failed to join. It now follows the waiting call's state, and answering checks first.

const me = 'me@dm.sa';
const call = (over: Partial<Call> = {}, mine: Call['members'][number]['state'] = 'ringing'): Call => ({
  id: 'waiting-1',
  conversationId: 'chat-omar',
  conversationKind: 'direct',
  video: false,
  startedBy: 'omar@dm.sa',
  startedAt: '2026-12-05T10:00:00.000Z',
  answeredAt: null,
  endedAt: null,
  endReason: null,
  members: [
    {user: 'omar@dm.sa', state: 'joined'},
    {user: me, state: mine},
  ],
  ...over,
});
const none = new Set<string>();

describe('ringing for me', () => {
  it('only while the call is live, someone else started it, and I am still being rung', () => {
    expect(ringingFor(call(), me)).toBe(true);
    expect(ringingFor(call({endedAt: '2026-12-05T10:00:05.000Z'}), me)).toBe(false);
    expect(ringingFor(call({}, 'declined'), me)).toBe(false);
    expect(ringingFor(call({}, 'joined'), me)).toBe(false); // answered on another device
    expect(ringingFor(call({startedBy: me}), me)).toBe(false);
    expect(ringingFor(null, me)).toBe(false);
    expect(ringingFor(call(), undefined)).toBe(false);
  });
});

describe('the call-waiting prompt', () => {
  it('appears for a second caller while I am on a call, once per call', () => {
    const shown = waitingAfter(null, call(), me, 'current-1', true, none);
    expect(shown).toEqual({call: call(), phase: 'ringing'});
    expect(waitingAfter(null, call(), me, 'current-1', true, new Set(['waiting-1']))).toBeNull();
    // Not on a call: the ordinary incoming screen rings instead.
    expect(waitingAfter(null, call(), me, null, false, none)).toBeNull();
    // News of my own call is not a waiting call.
    expect(waitingAfter(null, call({id: 'current-1'}), me, 'current-1', true, none)).toBeNull();
  });

  it('goes away by itself when the second caller hangs up, or it is answered or declined elsewhere', () => {
    const shown: Waiting = {call: call(), phase: 'ringing'};
    const hungUp = call({endedAt: '2026-12-05T10:00:09.000Z', endReason: 'missed'}, 'missed');
    expect(waitingAfter(shown, hungUp, me, 'current-1', true, none)).toBeNull();
    expect(waitingAfter(shown, call({}, 'joined'), me, 'current-1', true, none)).toBeNull();
    expect(waitingAfter(shown, call({}, 'declined'), me, 'current-1', true, none)).toBeNull();
    // Also after my own call ended meanwhile.
    expect(waitingAfter(shown, hungUp, me, null, false, none)).toBeNull();
  });

  it('says "Call ended" instead when it stops ringing just after End call & answer was pressed', () => {
    const checking: Waiting = {call: call(), phase: 'checking'};
    const hungUp = call({endedAt: '2026-12-05T10:00:09.000Z', endReason: 'missed'}, 'missed');
    expect(waitingAfter(checking, hungUp, me, 'current-1', true, none)).toEqual({
      call: hungUp,
      phase: 'ended',
    });
    // "Call ended" stays put until its moment is over.
    const ended: Waiting = {call: hungUp, phase: 'ended'};
    expect(waitingAfter(ended, hungUp, me, 'current-1', true, none)).toBe(ended);
  });

  it('keeps the latest news of a call still ringing, and shows one caller at a time', () => {
    const shown: Waiting = {call: call(), phase: 'ringing'};
    const confirmed = call({
      members: [
        {user: 'omar@dm.sa', state: 'joined'},
        {user: me, state: 'ringing', ringingAt: '2026-12-05T10:00:01.000Z'},
      ],
    });
    expect(waitingAfter(shown, confirmed, me, 'current-1', true, none)).toEqual({
      call: confirmed,
      phase: 'ringing',
    });
    const third = call({id: 'waiting-2', startedBy: 'sara@dm.sa'});
    expect(waitingAfter(shown, third, me, 'current-1', true, none)).toBe(shown);
    // Once "Call ended" shows, a new caller may take its place.
    const ended: Waiting = {call: call({endedAt: 'x'}), phase: 'ended'};
    expect(waitingAfter(ended, third, me, 'current-1', true, none)).toEqual({
      call: third,
      phase: 'ringing',
    });
  });
});

describe('End call & answer checks with the panel first', () => {
  it('answers only a call the panel says still rings for me', async () => {
    const fresh = call({members: [{user: 'omar@dm.sa', state: 'joined'}, {user: me, state: 'ringing'}]});
    const live = jest.fn(async () => [call({id: 'other'}), fresh]);
    await expect(stillRinging('waiting-1', me, live)).resolves.toEqual({state: 'ringing', call: fresh});
  });

  it('keeps my call when the caller already hung up or it was answered elsewhere', async () => {
    await expect(stillRinging('waiting-1', me, async () => [])).resolves.toEqual({state: 'over'});
    await expect(stillRinging('waiting-1', me, async () => [call({}, 'joined')])).resolves.toEqual({
      state: 'over',
    });
  });

  it('keeps my call when the panel cannot be reached', async () => {
    const live = async (): Promise<Call[]> => {
      throw new Error('offline');
    };
    await expect(stillRinging('waiting-1', me, live)).resolves.toEqual({state: 'unreachable'});
  });
});

describe('an outgoing call that never connected', () => {
  it('ends with "Declined" or "No answer" on the screen, nothing for a call that was answered', () => {
    expect(outgoingEnd(call({endedAt: 'x', endReason: 'declined'}))).toBe('Declined');
    expect(outgoingEnd(call({endedAt: 'x', endReason: 'missed'}))).toBe('No answer');
    expect(outgoingEnd(call({endedAt: 'x', endReason: 'completed', answeredAt: 'y'}))).toBeNull();
    expect(outgoingEnd(call({endedAt: 'x', endReason: 'missed', answeredAt: 'y'}))).toBeNull();
    expect(outgoingEnd(call())).toBeNull(); // still ringing
  });
});
