import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';

// Approval cards that wait (documents.ts, waiting.ts): how long a card has waited, a decided card's folded
// line, "Waiting for me" from the panel's signed link, and the ready-made Reject reasons.

jest.mock('../src/messenger/session', () => ({currentSession: () => ({sid: 's1', user: 'info@dm.sa'}), erpCall: jest.fn()}));
const mockLogError = jest.fn();
jest.mock('../src/messenger/errorLog', () => ({logError: (...a: unknown[]) => mockLogError(...a)}));

import {
  DECIDED_STATES,
  docDecided,
  docDecision,
  docFoldLine,
  docWaiting,
  docWaitingSince,
  erpDate,
  waitedText,
  waitTone,
  WAITING_STATES,
  type DocumentApproval,
} from '../src/messenger/documents';
import {
  DEFAULT_REJECT_REASONS,
  pendingNow,
  pendingView,
  reasonsFor,
  refreshPending,
  setPendingSource,
  setRejectReasons,
  ticketLine,
  toggleReason,
  touchesPending,
  withReason,
  type TicketSummary,
} from '../src/messenger/waiting';

const riyadh = (s: string) => new Date(`${s}+03:00`);
const order = (over: Partial<DocumentApproval> = {}): DocumentApproval => ({
  kind: 'document',
  doctype: 'Sales Order',
  name: 'SO-1',
  state: 'Pending CEO Approval',
  modified: '2026-12-17 16:00:00',
  currency: 'SAR',
  total: 1150,
  netTotal: 1000,
  partyName: 'Acme Trading',
  history: [
    {state: 'Created', at: '2026-12-17 08:00:00'},
    {state: 'Pending CEO Approval', at: '2026-12-17 09:00:00'},
  ],
  ...over,
});

describe('waiting cards', () => {
  it('knows the waiting and the decided steps (the panel’s)', () => {
    expect(WAITING_STATES).toContain('Pending');
    expect(docWaiting(order())).toBe(true);
    expect(docDecided(order())).toBe(false);
    for (const state of DECIDED_STATES) expect(docDecided(order({state}))).toBe(true);
    // On hold and under review stay open, neither waiting-with-age nor folded.
    expect(docWaiting(order({state: 'On-Hold'}))).toBe(false);
    expect(docDecided(order({state: 'On-Hold'}))).toBe(false);
  });
  it("reads ERP's times as Riyadh time", () => {
    expect(erpDate('2026-12-17 10:05:33.123456')?.toISOString()).toBe('2026-12-17T07:05:33.000Z');
    expect(erpDate('')).toBeNull();
  });
  it('waits since the move to its step, a send back, its creation, its last change, or its posting', () => {
    const now = riyadh('2026-12-17T18:00:00');
    expect(docWaitingSince(order(), null, now)).toEqual(riyadh('2026-12-17T09:00:00'));
    const back = order({history: [...order().history!, {state: 'Approved', at: '2026-12-17 10:00:00'}, {state: 'Sent Back by CEO', at: '2026-12-17 12:00:00'}]});
    expect(docWaitingSince(back, null, now)).toEqual(riyadh('2026-12-17T12:00:00'));
    expect(docWaitingSince(order({state: 'Pending', history: [{state: 'Created', at: '2026-12-17 07:30:00'}]}), null, now)).toEqual(riyadh('2026-12-17T07:30:00'));
    expect(docWaitingSince(order({history: [{state: 'Created', at: 'x'}, {state: 'Pending Check', at: '2026-12-17 08:30:00'}]}), null, now)).toEqual(
      riyadh('2026-12-17T16:00:00'),
    );
    expect(docWaitingSince(order({history: [], modified: undefined}), '2026-12-17T10:00:00Z', now)).toEqual(new Date('2026-12-17T10:00:00Z'));
    expect(docWaitingSince(order({history: [], modified: undefined}), undefined, now)).toBeNull();
    // Never in the future (a phone clock behind ERP's).
    expect(docWaitingSince(order(), null, riyadh('2026-12-17T08:00:00'))).toEqual(riyadh('2026-12-17T08:00:00'));
  });
  it('says how long, in English and Arabic, and how late', () => {
    expect(waitedText(45 * 60_000)).toBe('45m');
    expect(waitedText(5 * 3_600_000 + 10 * 60_000)).toBe('5h');
    expect(waitedText(27 * 3_600_000)).toBe('1d 3h');
    expect(waitedText(48 * 3_600_000)).toBe('2d');
    expect(waitedText(5 * 3_600_000, 'ar')).toBe('5 س');
    expect(waitedText(27 * 3_600_000, 'ar')).toBe('1 ي 3 س');
    expect(waitTone(3 * 3_600_000)).toBe('fresh');
    expect(waitTone(4 * 3_600_000)).toBe('late');
    expect(waitTone(25 * 3_600_000)).toBe('old');
  });
});

describe('a decided card folded to a line', () => {
  it('party · amount before VAT · who · when', () => {
    const approved = order({
      state: 'Approved',
      approvals: {division: {user: 's@x', name: 'Sales Head'}, divisionOn: '2026-12-16 09:00:00', ceo: {user: 'i@x', name: 'CEO Office'}, ceoOn: '2026-12-16 14:05:00'},
    });
    expect(docDecision(approved)).toEqual({who: 'CEO Office', at: '16 Dec 14:05'});
    expect(docFoldLine(approved)).toBe('Acme Trading · 1,000.00 SAR · CEO Office · 16 Dec 14:05');
    const rejected = order({state: 'Rejected', approvals: {rejected: {user: 'i@x', name: 'CEO Office'}, rejectedOn: '2026-12-16 15:00:00'}});
    expect(docFoldLine(rejected)).toBe('Acme Trading · 1,000.00 SAR · CEO Office · 16 Dec 15:00');
    const back = order({state: 'Sent Back by CEO', approvals: {sentBack: {user: 'i@x', name: 'CEO'}, sentBackOn: '2026-12-16 16:00:00'}});
    expect(docDecision(back)).toEqual({who: 'CEO', at: '16 Dec 16:00'});
  });
  it('a vehicle shows its plate; a request its type; no amount for a letter, a memo, an MR or a salary change', () => {
    const van = order({doctype: 'Materials Service General Request Form', state: 'Approved', vehicle: {plate: 'ABC 123'}, total: 700, netTotal: null, partyName: null});
    expect(docFoldLine(van)).toBe('ABC 123 · 700.00 SAR');
    const salary = order({doctype: 'Salary Change', state: 'Approved', partyName: null, total: 9000, netTotal: null, request: {type: 'Increase', subject: 'Employee A'}});
    expect(docFoldLine(salary)).toBe('Increase · Employee A');
    const mr = order({doctype: 'Material Request', state: 'Rejected', partyName: null, total: 0, request: {subject: 'Pipes'}});
    expect(docFoldLine(mr, 'ar')).toBe('Pipes');
  });
  it('with no approval stamps, the last step in its history', () => {
    const cancelled = order({state: 'cancelled', history: [{state: 'cancelled', by: {user: 'a@x', name: 'Accounts'}, at: '2026-12-16 11:00:00'}]});
    expect(docDecision(cancelled)).toEqual({who: 'Accounts', at: '16 Dec 11:00'});
  });
});

describe('ready-made Reject reasons', () => {
  afterEach(() => setRejectReasons(undefined));
  it('the default list, by document, in the card’s language, sent in English', () => {
    expect(reasonsFor('Sales Order', 'en').map(r => r.text)).toEqual([
      'Margin too low',
      'Please attach the cost sheet',
      "Customer's credit is overdue",
      'Wrong items or quantities',
      'Please call me',
    ]);
    expect(reasonsFor('Purchase Order', 'en').map(r => r.text)).toEqual(['Price too high', 'Wrong items or quantities', 'Please call me']);
    expect(reasonsFor('Quotation', 'ar')[0]).toEqual({label: 'هامش الربح منخفض', text: 'Margin too low'});
    expect(DEFAULT_REJECT_REASONS.every(r => r.ar)).toBe(true);
  });
  it("the panel's list replaces it; [] shows none; an older panel (nothing) keeps the default", () => {
    setRejectReasons([{en: 'Too late', ar: 'متأخر'}, {en: 'Only quotations', doctypes: ['Quotation']}, {ar: 'no english'}, 'plain']);
    expect(reasonsFor('Sales Order', 'ar')).toEqual([{label: 'متأخر', text: 'Too late'}]);
    expect(reasonsFor('Quotation', 'en').map(r => r.text)).toEqual(['Too late', 'Only quotations']);
    setRejectReasons([]);
    expect(reasonsFor('Sales Order', 'en')).toEqual([]);
    setRejectReasons(undefined);
    expect(reasonsFor('Sales Order', 'en')).toHaveLength(5);
  });
  it('a chip adds its reason once to what is written', () => {
    expect(withReason('', 'Margin too low')).toBe('Margin too low');
    expect(withReason('Margin too low', 'Please call me')).toBe('Margin too low. Please call me');
    expect(withReason('margin too low.', 'Margin too low')).toBe('margin too low.');
    expect(withReason('Check the rate; ', 'Please call me')).toBe('Check the rate. Please call me');
  });
  it('tapped again, a chip takes its reason out and keeps what was typed', () => {
    expect(toggleReason('', 'Margin too low')).toBe('Margin too low');
    expect(toggleReason('Margin too low', 'Margin too low')).toBe('');
    expect(toggleReason('Margin too low. Please call me', 'Margin too low')).toBe('Please call me');
    expect(toggleReason('Margin too low. Please call me', 'Please call me')).toBe('Margin too low');
    expect(toggleReason('Check the rate. Margin too low. Please call me', 'margin too low')).toBe('Check the rate. Please call me');
  });
});

describe('Waiting for me', () => {
  const item = (over: Record<string, unknown> = {}) => ({
    messageId: 'm1',
    conversationId: 'c1',
    group: 'Sales Order approvals',
    since: '2026-12-17T06:00:00.000Z',
    card: {kind: 'document', doctype: 'Sales Order', name: 'SO-1', state: 'Pending CEO Approval', netTotal: 1000},
    ...over,
  });
  let replies: (() => Promise<any>)[] = [];
  const fetched: string[] = [];
  beforeEach(() => {
    // The read a new link schedules waits: each test reads when it says so.
    jest.useFakeTimers();
    replies = [];
    fetched.length = 0;
    mockLogError.mockClear();
    (globalThis as any).fetch = jest.fn(async (url: string) => {
      fetched.push(url);
      const next = replies.shift();
      if (!next) throw new Error('no reply');
      return next();
    });
  });
  afterEach(() => {
    setPendingSource(null);
    jest.useRealTimers();
  });

  it("keeps only what is well formed from the panel's answer", () => {
    expect(pendingView(null)).toBeNull();
    expect(pendingView({items: 'x'})).toBeNull();
    const view = pendingView({items: [item(), item({messageId: ''}), item({since: 'soon'}), item({card: {doctype: 'Sales Order'}}), 5], approver: false});
    expect(view?.items.map(x => x.messageId)).toEqual(['m1']);
    // Something waiting means an approver, whatever the flag says.
    expect(view?.approver).toBe(true);
    expect(pendingView({items: [], approver: true})).toEqual({items: [], approver: true});
  });

  it('hidden with an older panel (no link); read from the link when there is one', async () => {
    setPendingSource(undefined);
    expect(pendingNow().supported).toBe(false);
    await refreshPending();
    expect(fetched).toEqual([]);

    replies.push(async () => ({ok: true, status: 200, json: async () => ({items: [item()], approver: true})}));
    setPendingSource('https://panel.example/api/messenger/v1/approvals/pending?t=abc', []);
    expect(pendingNow().supported).toBe(true);
    await refreshPending();
    expect(fetched).toEqual(['https://panel.example/api/messenger/v1/approvals/pending?t=abc']);
    expect(pendingNow()).toMatchObject({supported: true, approver: true, error: false, loading: false});
    expect(pendingNow().items.map(x => x.card.name)).toEqual(['SO-1']);
  });

  it('a refused or failed read keeps what it had and says so; signing out clears it', async () => {
    replies.push(async () => ({ok: true, status: 200, json: async () => ({items: [item()], approver: true})}));
    setPendingSource('https://panel.example/p?t=a');
    await refreshPending();
    replies.push(async () => ({ok: false, status: 401, json: async () => ({})}));
    await refreshPending();
    expect(pendingNow()).toMatchObject({error: true, loading: false});
    expect(pendingNow().items).toHaveLength(1);
    expect(mockLogError).toHaveBeenCalledTimes(1);
    replies.push(async () => {
      throw new Error('Network request failed');
    });
    await refreshPending();
    expect(mockLogError).toHaveBeenCalledTimes(1); // offline: not reported
    setPendingSource(null);
    expect(pendingNow()).toMatchObject({supported: false, items: [], approver: false});
  });

  it('a fresh link for the same person keeps what shows; coming back to the front reads again', async () => {
    const {AppState} = require('react-native');
    let onChange: (s: string) => void = () => {};
    const listen = jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, fn: (s: string) => void) => {
      onChange = fn;
      return {remove: () => {}};
    }) as any);
    replies.push(async () => ({ok: true, status: 200, json: async () => ({items: [item()], approver: true})}));
    setPendingSource('https://panel.example/p?t=1');
    await refreshPending();
    // Messenger started again: a newly signed link; the list stays while the new one is read.
    setPendingSource('https://panel.example/p?t=2');
    expect(pendingNow().items).toHaveLength(1);
    replies.push(async () => ({ok: true, status: 200, json: async () => ({items: [], approver: true})}));
    await jest.runOnlyPendingTimersAsync();
    expect(fetched.at(-1)).toBe('https://panel.example/p?t=2');
    expect(pendingNow().items).toEqual([]);
    // An approver: every return to the front reads again.
    replies.push(async () => ({ok: true, status: 200, json: async () => ({items: [], approver: false})}));
    onChange('active');
    await jest.runOnlyPendingTimersAsync();
    expect(fetched).toHaveLength(3);
    // No buttons on any card: not again within half an hour.
    onChange('active');
    await jest.runOnlyPendingTimersAsync();
    expect(fetched).toHaveLength(3);
    listen.mockRestore();
  });

  it('another person signing in never sees the last one’s list, nor an answer still on its way for them', async () => {
    replies.push(async () => ({ok: true, status: 200, json: async () => ({items: [item()], approver: true})}));
    setPendingSource('https://panel.example/p?t=a1', [], 'First@dm.sa');
    await refreshPending();
    expect(pendingNow().items).toHaveLength(1);
    // A newer link for the same person (any case) keeps what shows until it is read.
    setPendingSource('https://panel.example/p?t=a2', [], 'first@dm.sa');
    expect(pendingNow().items).toHaveLength(1);
    // The first person's read is slow; meanwhile someone else's Messenger starts.
    let answer: (v: any) => void = () => {};
    replies.push(() => new Promise(resolve => (answer = resolve)));
    const slow = refreshPending();
    setPendingSource('https://panel.example/p?t=b1', [], 'second@dm.sa');
    expect(pendingNow()).toMatchObject({supported: true, items: [], approver: false, loadedAt: 0});
    answer({ok: true, status: 200, json: async () => ({items: [item(), item({messageId: 'm2'})], approver: true})});
    await slow;
    expect(pendingNow().items).toEqual([]);
    replies.push(async () => ({ok: true, status: 200, json: async () => ({items: [], approver: false})}));
    await jest.runOnlyPendingTimersAsync();
    expect(fetched.at(-1)).toBe('https://panel.example/p?t=b1');
    expect(pendingNow()).toMatchObject({items: [], approver: false});
  });

  it('air tickets keep their kind and show who flies, the route and the fare', () => {
    const ticket = {kind: 'travel', doctype: 'Travel Request', name: 'HR-TRQ-1', state: 'Pending Approval by CEO', partyName: 'Traveller A + 1', route: 'RUH → COK', total: 1840, currency: 'SAR', options: 0};
    const view = pendingView({items: [item({card: ticket, group: 'Coordinator A'}), item({messageId: 'm2', card: {...ticket, doctype: 'Sales Order'}})]});
    expect(view?.items.map(x => x.card.kind)).toEqual(['travel', 'document']);
    const card = view!.items[0].card as TicketSummary;
    expect(ticketLine(card, n => `${n} options`)).toBe('Traveller A + 1 · RUH → COK · 1,840.00 SAR');
    expect(ticketLine({...card, total: null, options: 3}, n => `${n} options`)).toBe('Traveller A + 1 · RUH → COK · 3 options');
  });

  it('a card changing reads the list again only for someone who decides cards, or whom it names', async () => {
    const doc = {kind: 'document', doctype: 'Sales Order', actors: {Approve: ['Boss@dm.sa']}};
    replies.push(async () => ({ok: true, status: 200, json: async () => ({items: [], approver: false})}));
    setPendingSource('https://panel.example/p?t=x', [], 'clerk@dm.sa');
    await refreshPending();
    expect(touchesPending(doc, 'clerk@dm.sa')).toBe(false);
    expect(touchesPending(doc, 'boss@dm.sa')).toBe(true);
    expect(touchesPending({doctype: 'Travel Request', state: 'Approved'}, 'clerk@dm.sa')).toBe(false);
    expect(touchesPending({kind: 'pending-reminder', items: []}, 'boss@dm.sa')).toBe(false);
    expect(touchesPending(null, 'boss@dm.sa')).toBe(false);
    replies.push(async () => ({ok: true, status: 200, json: async () => ({items: [], approver: true})}));
    await refreshPending();
    expect(touchesPending(doc, 'clerk@dm.sa')).toBe(true);
    expect(touchesPending({doctype: 'Travel Request', state: 'Approved'}, 'clerk@dm.sa')).toBe(true);
    expect(touchesPending({kind: 'delivery'}, 'clerk@dm.sa')).toBe(false);
  });

  it('only https links are used', () => {
    setPendingSource('javascript:alert(1)');
    expect(pendingNow().supported).toBe(false);
  });
});
