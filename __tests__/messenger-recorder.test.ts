import {
  CANCEL_DX,
  IDLE,
  LOCK_DY,
  MAX_SECONDS,
  MIN_HOLD_MS,
  WARN_SECONDS,
  active,
  clearDrafts,
  draftFor,
  dropDraft,
  recordingNow,
  saveDraft,
  squeeze,
  step,
  voiceName,
  warning,
  type Draft,
  type RecEffect,
  type RecEvent,
  type RecState,
} from '../src/messenger/recorder';

const T0 = 1_000_000;

// Runs events in order; returns the final state and every effect asked for.
function run(events: RecEvent[], from: RecState = IDLE) {
  let state = from;
  const effects: RecEffect[] = [];
  for (const e of events) {
    const next = step(state, e);
    state = next.state;
    effects.push(...next.effects);
  }
  return {state, effects};
}
const types = (effects: RecEffect[]) => effects.map(e => e.type);
const press = (screenReader = false): RecEvent => ({
  type: 'press',
  chat: 'c1',
  now: T0,
  screenReader,
});
const draft: Draft = {chat: 'c1', uri: 'file:///v.m4a', duration: 12, levels: [0.5]};

// Holding the microphone for `seconds`.
function holding(seconds: number) {
  return run([press(), {type: 'started'}, {type: 'progress', elapsed: seconds}]);
}

describe('voice recorder: hold to record', () => {
  it('starts on press and records once the microphone opens, with a tick', () => {
    const pressed = step(IDLE, press());
    expect(pressed.state).toMatchObject({phase: 'starting', chat: 'c1', locked: false});
    expect(types(pressed.effects)).toEqual(['start']);
    const started = step(pressed.state, {type: 'started'});
    expect(started.state).toMatchObject({phase: 'holding', chat: 'c1', elapsed: 0});
    expect(types(started.effects)).toEqual(['tick']);
    expect(recordingNow(started.state)).toBe(true);
    expect(active(started.state)).toBe(true);
  });

  it('sends on release after a proper hold', () => {
    const {state} = holding(3.2);
    const released = step(state, {type: 'release', now: T0 + 3300});
    expect(released.state).toEqual(IDLE);
    expect(released.effects).toEqual([{type: 'send', chat: 'c1'}]);
  });

  it('a press while already recording does nothing', () => {
    const {state} = holding(2);
    expect(step(state, press())).toEqual({state, effects: []});
  });

  it('throws away a very short hold and shows the hint', () => {
    // Under half a second of holding.
    const quick = run([press(), {type: 'started'}, {type: 'progress', elapsed: 1.5}]);
    const a = step(quick.state, {type: 'release', now: T0 + MIN_HOLD_MS - 1});
    expect(a.state).toEqual({phase: 'idle', hint: true});
    expect(types(a.effects)).toEqual(['discard']);
    // Held long enough, but under a second of sound.
    const b = step(holding(0.6).state, {type: 'release', now: T0 + 900});
    expect(b.state).toEqual({phase: 'idle', hint: true});
    expect(types(b.effects)).toEqual(['discard']);
  });

  it('a tap released before the microphone opened is thrown away, never recorded', () => {
    const {state, effects} = run([press(), {type: 'release', now: T0 + 80}]);
    expect(state).toEqual({phase: 'idle', hint: true});
    expect(types(effects)).toEqual(['start', 'discard']);
    // The microphone opens afterwards: closed again at once.
    const late = step(state, {type: 'started'});
    expect(late.state).toBe(state);
    expect(types(late.effects)).toEqual(['discard']);
  });

  it('the hint goes away', () => {
    expect(step({phase: 'idle', hint: true}, {type: 'hideHint'}).state).toEqual(IDLE);
  });

  it('a file too short after all shows the hint', () => {
    expect(step(IDLE, {type: 'short'}).state).toEqual({phase: 'idle', hint: true});
  });

  it('permission denied or a failure goes back to idle; a permission given just now hints', () => {
    const starting = step(IDLE, press()).state;
    expect(step(starting, {type: 'failed'}).state).toEqual(IDLE);
    expect(step(starting, {type: 'failed', granted: true}).state).toEqual({
      phase: 'idle',
      hint: true,
    });
  });
});

describe('voice recorder: slide to cancel and to lock', () => {
  it('sliding left past the line cancels with a tick, and nothing is sent', () => {
    const {state} = holding(4);
    const near = step(state, {type: 'move', dx: -CANCEL_DX + 10, dy: 0});
    expect(near.state).toBe(state);
    const gone = step(state, {type: 'move', dx: -CANCEL_DX, dy: 0});
    expect(gone.state).toEqual(IDLE);
    expect(types(gone.effects)).toEqual(['discard', 'tick']);
    // Letting go afterwards sends nothing.
    expect(step(gone.state, {type: 'release', now: T0 + 5000}).effects).toEqual([]);
  });

  it('sliding up onto the lock records hands-free; letting go then does not send', () => {
    const {state} = holding(4);
    const locked = step(state, {type: 'move', dx: 0, dy: -LOCK_DY});
    expect(locked.state).toEqual({phase: 'locked', chat: 'c1', elapsed: 4, paused: false});
    expect(types(locked.effects)).toEqual(['tick']);
    const released = step(locked.state, {type: 'release', now: T0 + 5000});
    expect(released).toEqual({state: locked.state, effects: []});
  });

  it('the system taking the finger away locks rather than sends', () => {
    const {state} = holding(4);
    const r = step(state, {type: 'lock'});
    expect(r.state).toMatchObject({phase: 'locked'});
    expect(r.effects).toEqual([]);
  });
});

describe('voice recorder: locked', () => {
  const locked = (): RecState => ({phase: 'locked', chat: 'c1', elapsed: 20, paused: false});

  it('pauses and resumes', () => {
    const p = step(locked(), {type: 'pause'});
    expect(p.state).toMatchObject({paused: true});
    expect(types(p.effects)).toEqual(['pause']);
    expect(step(p.state, {type: 'pause'}).effects).toEqual([]);
    const r = step(p.state, {type: 'resume'});
    expect(r.state).toMatchObject({paused: false});
    expect(types(r.effects)).toEqual(['resume']);
  });

  it('delete throws it away', () => {
    const r = step(locked(), {type: 'delete'});
    expect(r.state).toEqual(IDLE);
    expect(types(r.effects)).toEqual(['discard']);
  });

  it('send sends it', () => {
    expect(step(locked(), {type: 'send'}).effects).toEqual([{type: 'send', chat: 'c1'}]);
  });

  it('stop keeps it, then shows it to listen to before sending', () => {
    const stopping = step(locked(), {type: 'stop'});
    expect(stopping.state).toEqual({phase: 'stopping', chat: 'c1', elapsed: 20});
    expect(stopping.effects).toEqual([{type: 'keep', chat: 'c1'}]);
    const preview = step(stopping.state, {type: 'stopped', draft});
    expect(preview.state).toEqual({phase: 'preview', chat: 'c1', draft});
  });

  it('a screen reader tap starts locked recording directly', () => {
    const {state, effects} = run([press(true), {type: 'started'}]);
    expect(state).toEqual({phase: 'locked', chat: 'c1', elapsed: 0, paused: false});
    expect(types(effects)).toEqual(['start', 'tick']);
    // The tap's own release does not stop or send it.
    const pressedOnly = step(IDLE, press(true)).state;
    expect(step(pressedOnly, {type: 'release', now: T0 + 50}).state).toBe(pressedOnly);
  });
});

describe('voice recorder: preview', () => {
  const preview: RecState = {phase: 'preview', chat: 'c1', draft};

  it('sends the draft', () => {
    const r = step(preview, {type: 'send'});
    expect(r.state).toEqual(IDLE);
    expect(r.effects).toEqual([{type: 'sendDraft', draft}]);
  });

  it('deletes the draft', () => {
    const r = step(preview, {type: 'delete'});
    expect(r.state).toEqual(IDLE);
    expect(r.effects).toEqual([{type: 'deleteDraft', draft}]);
  });

  it('a draft is restored only when idle', () => {
    expect(step(IDLE, {type: 'restore', draft}).state).toEqual(preview);
    const {state} = holding(2);
    expect(step(state, {type: 'restore', draft}).state).toBe(state);
  });
});

describe('voice recorder: the length limit', () => {
  it('warns in the last 30 seconds', () => {
    expect(warning(holding(MAX_SECONDS - WARN_SECONDS - 1).state)).toBeNull();
    expect(warning(holding(MAX_SECONDS - WARN_SECONDS).state)).toBe(WARN_SECONDS);
    expect(warning(holding(MAX_SECONDS - 5.5).state)).toBe(6);
    expect(warning({phase: 'locked', chat: 'c1', elapsed: MAX_SECONDS - 10, paused: false})).toBe(
      10,
    );
    expect(warning(IDLE)).toBeNull();
  });

  it('is 15 minutes', () => {
    expect(MAX_SECONDS).toBe(1800);
  });

  it('a held recording is sent at the limit', () => {
    const {state} = holding(MAX_SECONDS - 1);
    const r = step(state, {type: 'progress', elapsed: MAX_SECONDS});
    expect(r.state).toEqual(IDLE);
    expect(r.effects).toEqual([{type: 'send', chat: 'c1'}]);
  });

  it('a locked recording stops into the preview at the limit, not sent', () => {
    const locked: RecState = {phase: 'locked', chat: 'c1', elapsed: MAX_SECONDS - 1, paused: false};
    const r = step(locked, {type: 'progress', elapsed: MAX_SECONDS + 0.2});
    expect(r.state).toMatchObject({phase: 'stopping', chat: 'c1'});
    expect(r.effects).toEqual([{type: 'keep', chat: 'c1'}]);
  });

  it('time only moves forward', () => {
    const {state} = holding(10);
    expect(step(state, {type: 'progress', elapsed: 9}).state).toBe(state);
  });
});

describe('voice recorder: leaving the chat never sends', () => {
  const states: RecState[] = [
    IDLE,
    {phase: 'idle', hint: true},
    {phase: 'starting', chat: 'c1', locked: false, pressedAt: T0},
    {phase: 'starting', chat: 'c1', locked: true, pressedAt: T0},
    {phase: 'holding', chat: 'c1', pressedAt: T0, elapsed: 7},
    {phase: 'locked', chat: 'c1', elapsed: 30, paused: false},
    {phase: 'locked', chat: 'c1', elapsed: 30, paused: true},
    {phase: 'stopping', chat: 'c1', elapsed: 30},
    {phase: 'preview', chat: 'c1', draft},
  ];

  it.each(states.map(s => [s.phase, s] as const))('from %s', (_, s) => {
    for (const e of [{type: 'leave'}, {type: 'chat', chat: 'c2'}] as RecEvent[]) {
      const r = step(s, e);
      expect(types(r.effects)).not.toContain('send');
      expect(types(r.effects)).not.toContain('sendDraft');
      expect(recordingNow(r.state)).toBe(false);
    }
  });

  it('a recording in progress is kept as the chat draft', () => {
    const held = step(holding(7).state, {type: 'leave'});
    expect(held.state).toEqual(IDLE);
    expect(held.effects).toEqual([{type: 'keep', chat: 'c1'}]);
    const locked = step({phase: 'locked', chat: 'c1', elapsed: 30, paused: true}, {type: 'leave'});
    expect(locked.effects).toEqual([{type: 'keep', chat: 'c1'}]);
    // Once kept, it shows to listen to (on coming back).
    expect(step(held.state, {type: 'stopped', draft}).state).toEqual({
      phase: 'preview',
      chat: 'c1',
      draft,
    });
  });

  it('a microphone still opening is closed', () => {
    const r = step(step(IDLE, press()).state, {type: 'leave'});
    expect(r.state).toEqual(IDLE);
    expect(types(r.effects)).toEqual(['discard']);
  });

  it('a draft being listened to stays', () => {
    const preview: RecState = {phase: 'preview', chat: 'c1', draft};
    expect(step(preview, {type: 'leave'})).toEqual({state: preview, effects: []});
  });

  it('switching chats keeps the draft for its own chat and clears the bar', () => {
    const preview: RecState = {phase: 'preview', chat: 'c1', draft};
    expect(step(preview, {type: 'chat', chat: 'c2'}).state).toEqual(IDLE);
    expect(step(preview, {type: 'chat', chat: 'c1'}).state).toBe(preview);
    const held = step(holding(7).state, {type: 'chat', chat: 'c2'});
    expect(held.effects).toEqual([{type: 'keep', chat: 'c1'}]);
  });

  it('after leaving, a late release or limit sends nothing', () => {
    const left = step(holding(7).state, {type: 'leave'}).state;
    expect(step(left, {type: 'release', now: T0 + 9000}).effects).toEqual([]);
    expect(step(left, {type: 'progress', elapsed: MAX_SECONDS}).effects).toEqual([]);
    expect(step(left, {type: 'send'}).effects).toEqual([]);
  });
});

describe('voice drafts', () => {
  afterEach(() => {
    clearDrafts();
  });

  it('one per chat, kept until sent or deleted', () => {
    expect(draftFor('c1')).toBeNull();
    saveDraft(draft);
    expect(draftFor('c1')).toBe(draft);
    expect(draftFor('c2')).toBeNull();
    dropDraft('c1', draft);
    expect(draftFor('c1')).toBeNull();
  });

  it('dropping an older draft leaves a newer one', () => {
    saveDraft(draft);
    const newer = {...draft, uri: 'file:///w.m4a'};
    saveDraft(newer);
    dropDraft('c1', draft);
    expect(draftFor('c1')).toBe(newer);
  });
});

describe('voice waveform and name', () => {
  it('squeezes the readings to the bars, keeping peaks', () => {
    expect(squeeze([], 4)).toEqual([0.08, 0.08, 0.08, 0.08]);
    expect(squeeze([0.1, 0.9, 0.2, 0.3], 2)).toEqual([0.9, 0.3]);
    expect(squeeze([0.5], 3)).toEqual([0.5, 0.5, 0.5]);
    expect(squeeze(Array(1000).fill(0.4), 40)).toHaveLength(40);
  });

  it('names the file as before', () => {
    expect(voiceName(new Date('2026-12-05T10:30:05Z'))).toBe('voice-2026-12-05-10-30-05.m4a');
  });
});
