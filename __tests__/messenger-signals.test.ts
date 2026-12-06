import {beforeEach, describe, expect, it, jest} from '@jest/globals';

const mockErpCall = jest.fn<(...args: any[]) => Promise<any>>();
jest.mock('../src/messenger/session', () => ({
  currentSession: () => ({sid: 's1', user: 'badr@dm.sa'}),
  erpCall: (...args: any[]) => mockErpCall(...args),
}));
import {answerSignal, canAnswerSignal, signalLines, signalState, type SignalApproval} from '../src/messenger/signals';

const card: SignalApproval = {
  doctype: 'CEO Signal', name: 'SIG-1', ref: 'SIGMSG-1', mode: 'assign', to: 'badr@dm.sa', kind: 'Risk',
  title: 'Customer overdue: ACME', why: 'SAR 1.2M overdue', action: 'Call them', note: 'Please call today.',
  subject: {doctype: 'Customer', name: 'ACME'}, cameBack: 0, state: 'open', sentOn: '2026-12-06 10:00',
};
beforeEach(() => mockErpCall.mockReset());

describe('CEO signal cards in Messenger', () => {
  it('only the person it was sent to can answer, while it is open', () => {
    expect(canAnswerSignal(card, 'badr@dm.sa')).toBe(true);
    expect(canAnswerSignal(card, 'info@dmgroupksa.com')).toBe(false);
    expect(canAnswerSignal({...card, state: 'done'}, 'badr@dm.sa')).toBe(false);
    expect(canAnswerSignal({...card, state: 'back'}, 'badr@dm.sa')).toBe(false);
  });

  it('answering calls ERP ceo_signals done with their session and the trimmed note', async () => {
    mockErpCall.mockResolvedValueOnce({message: {name: 'SIG-1', status: 'Actioned'}});
    await answerSignal(card, '  Called ACME, paying Sunday  ');
    expect(mockErpCall.mock.calls[0]).toEqual(['ceo_signals', {action: 'done', name: 'SIG-1', ref: 'SIGMSG-1', note: 'Called ACME, paying Sunday'}, 's1']);
    await expect(answerSignal(card, 'short')).rejects.toThrow('at least 10');
    expect(mockErpCall).toHaveBeenCalledTimes(1);
  });

  it('states and lines read like the desk card', () => {
    expect(signalState(card)).toEqual({label: 'To action', tone: ''});
    expect(signalState({...card, mode: 'justify'})).toEqual({label: 'Justification needed', tone: ''});
    expect(signalState({...card, state: 'done', mode: 'justify'})).toEqual({label: 'Justified', tone: 'ok'});
    expect(signalState({...card, state: 'back'}, 'ar').tone).toBe('no');
    expect(signalLines({...card, cameBack: 2, state: 'done', doneNote: 'Called them', doneBy: 'Badr', doneOn: '2026-12-06 11:00'})).toEqual([
      ['Why', 'SAR 1.2M overdue'],
      ['Suggested action', 'Call them'],
      ['Record', 'Customer: ACME'],
      ['Came back', '2 times'],
      ['What was done', 'Called them\nBadr · 2026-12-06 11:00'],
    ]);
  });
});
