import type {Call} from './types';

// The rules behind the call screen's prompts, kept apart from the screen so they can be
// tested: call waiting (someone calls while I'm on a call) and how an outgoing call that
// never connected ends ("No answer", "Declined", "Busy").

// Is this call ringing for me right now?
export function ringingFor(call: Call | null | undefined, me: string | null | undefined) {
  return (
    !!call &&
    !!me &&
    !call.endedAt &&
    call.startedBy !== me &&
    call.members.find(m => m.user === me)?.state === 'ringing'
  );
}

// The "X is calling" prompt over a call in progress. It follows the call's own state:
//   ringing   Decline or End call & answer
//   checking  End call & answer was pressed; the panel is asked whether it still rings
//   ended     it stopped ringing after Answer was pressed: "Call ended", my call carries on
export type WaitingPhase = 'ringing' | 'checking' | 'ended';
export type Waiting = {call: Call; phase: WaitingPhase; note?: string};

// News of a call (the live stream) while the prompt shows `waiting`. `current` is the call
// I'm in (null while mine has no id yet), `inCall` whether I'm on a call at all, and
// `asked` the calls already offered (each is offered once).
export function waitingAfter(
  waiting: Waiting | null,
  call: Call,
  me: string | null | undefined,
  current: string | null | undefined,
  inCall: boolean,
  asked: ReadonlySet<string>,
): Waiting | null {
  if (call.id === current) return waiting;
  if (waiting?.call.id === call.id) {
    if (waiting.phase === 'ended') return waiting;
    if (ringingFor(call, me)) return {...waiting, call};
    // Over, cancelled, declined or answered on another device: the prompt goes by itself,
    // unless Answer was just pressed, which then hears "Call ended".
    return waiting.phase === 'checking' ? {call, phase: 'ended'} : null;
  }
  // One prompt at a time; a second caller rings out.
  if (waiting && waiting.phase !== 'ended') return waiting;
  if (inCall && ringingFor(call, me) && !asked.has(call.id))
    return {call, phase: 'ringing'};
  return waiting;
}

// Before ending my call for the waiting one: does it still ring for me? Asked of the panel
// (calls.live), never assumed: the caller may have hung up a moment ago.
export type StillRinging =
  | {state: 'ringing'; call: Call}
  | {state: 'over'}
  | {state: 'unreachable'};
export async function stillRinging(
  callId: string,
  me: string | null | undefined,
  live: () => Promise<Call[]>,
): Promise<StillRinging> {
  let calls: Call[];
  try {
    calls = await live();
  } catch {
    return {state: 'unreachable'};
  }
  const call = calls.find(c => c.id === callId);
  return call && ringingFor(call, me) ? {state: 'ringing', call} : {state: 'over'};
}

// An outgoing call that never connected ends with a word on the call screen (for a
// moment, then the screen closes) instead of a pop-up to dismiss.
export type Outcome = 'No answer' | 'Declined' | 'Busy';
export const OUTCOME_MS = 2000;
export function outgoingEnd(call: Call): Outcome | null {
  if (!call.endedAt) return call.endReason === 'declined' ? 'Declined' : null;
  if (call.answeredAt) return null;
  if (call.endReason === 'declined') return 'Declined';
  if (call.endReason === 'missed') return 'No answer';
  return null;
}
