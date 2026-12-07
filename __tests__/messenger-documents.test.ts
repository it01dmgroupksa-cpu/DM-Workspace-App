import {beforeEach, describe, expect, it, jest} from '@jest/globals';

const mockErpCall = jest.fn<(...args: any[]) => Promise<any>>();
jest.mock('../src/messenger/session', () => ({
  currentSession: () => ({sid: 's1', user: 'info@dm.sa'}),
  erpCall: (...args: any[]) => mockErpCall(...args),
}));
import {
  decideDocument,
  docActions,
  docFace,
  docPdfUrl,
  docPopups,
  docState,
  isDocumentApproval,
  receiptUrl,
  type DocumentApproval,
} from '../src/messenger/documents';

const order = (over: Partial<DocumentApproval> = {}): DocumentApproval => ({
  kind: 'document',
  doctype: 'Sales Order',
  name: 'SO-DM-2026-19483',
  state: 'Pending CEO Approval',
  date: '2026-12-01',
  currency: 'SAR',
  total: 42320,
  partyName: 'Aswar Al Gharbia',
  division: 'Durar Masagh',
  paymentTerms: 'Credit 15 Days',
  schedule: [{due: '2026-12-16'}],
  account: {party: 'CUST-1', partyType: 'Customer', outstanding: 18000, overdue: 6000, lastPaymentDate: '2026-11-20', lastPaymentAmount: 12000},
  actors: {Approve: ['info@dm.sa'], Reject: ['info@dm.sa']},
  approvals: {division: {user: 'safa@dm.sa', name: 'Safa Nakwa'}, divisionOn: '2026-12-01 09:12:00'},
  lines: [
    {code: '13002231', name: 'HDG Pipe', qty: 364, uom: 'PCS', kg: 7982.52, rate: 100, net: 36400, perKg: 4.56},
    {code: 'X', name: 'Fittings', qty: 10, uom: 'PCS', kg: null, rate: 40, net: 400, perKg: null},
  ],
  weighedLines: 1,
  totalKg: 7982.52,
  ...over,
});

beforeEach(() => mockErpCall.mockReset());

describe('document approval cards', () => {
  it('recognises a document card and not an air ticket', () => {
    expect(isDocumentApproval(order())).toBe(true);
    expect(isDocumentApproval({doctype: 'Travel Request', name: 'x', state: 'y'})).toBe(false);
    expect(isDocumentApproval(null)).toBe(false);
  });

  it('gives buttons only to the people ERP names', () => {
    expect(docActions(order(), 'info@dm.sa')).toEqual(['Approve', 'Reject']);
    expect(docActions(order(), 'safa@dm.sa')).toEqual([]);
    expect(docActions(order({state: 'Approved', actors: {'CEO Reject': ['info@dm.sa']}}), 'info@dm.sa')).toEqual(['CEO Reject']);
    expect(docActions(order(), null)).toEqual([]);
  });

  it('keeps the face short, with weighed lines and overdue in red', () => {
    const face = docFace(order());
    expect(face.map(r => r[0])).toEqual(['Customer', 'Total', 'Weight', 'Terms', 'Overdue', 'Approved by']);
    expect(face[1][1]).toBe('42,320.00 SAR with VAT');
    expect(face[2][1]).toBe('7,982.52 kg · 1 of 2 lines weighed');
    expect(face[3][1]).toBe('Credit 15 Days · due 16 Dec');
    expect(face[4][2]).toBe(true);
    expect(face[5][1]).toBe('Safa Nakwa · 1 Dec 09:12');
  });

  it('shows a foreign-currency total with its SAR value', () => {
    const face = docFace(order({doctype: 'Purchase Order', currency: 'USD', total: 20000, baseTotal: 75100}));
    expect(face[1]).toEqual(['Total', '20,000.00 USD with VAT · ≈ 75,100.00 SAR']);
  });

  it('says why an approved card can no longer be sent back', () => {
    const face = docFace(order({state: 'Approved', rejectBlocked: 'delivered', actors: {}}));
    expect(face[face.length - 1]).toEqual(['Send back', 'Not possible any more: already delivered']);
    expect(docState(order({state: 'Approved', approvals: {ceo: {user: 'info@dm.sa', name: 'Samiulla'}}})).label).toBe('Approved by the CEO');
    expect(docState(order({state: 'Sent Back by CEO'}))).toEqual({label: 'Sent back by the CEO', tone: 'no'});
  });

  it('a sent-back order names its copy, and the copy says what it replaces', () => {
    const approvals = {sentBack: {user: 'info@dm.sa', name: 'Samiulla'}, sentBackOn: '2026-12-03 10:00:00'};
    const old = docFace(order({state: 'Sent Back by CEO', note: 'Wrong rate', sentBackAs: 'SO-DM-2026-19483-1', approvals}));
    expect(old.slice(-3)).toEqual([
      ['Sent back by', 'Samiulla · 3 Dec 10:00'],
      ['Reason', 'Wrong rate'],
      ['Now', 'SO-DM-2026-19483-1, waiting for approval again'],
    ]);
    const copy = docFace(order({name: 'SO-DM-2026-19483-1', state: 'Pending Division Approval', amendedFrom: 'SO-DM-2026-19483', approvals}));
    expect(copy[copy.length - 1]).toEqual(['Replaces', 'SO-DM-2026-19483']);
  });

  it('shows vehicle popups and Arabic wording', () => {
    const vehicle = order({doctype: 'Vehicle Expense Request', vehicle: {plate: '1412 KTR', category: 'Maintenance', receipt: '/private/files/r.jpg'}, lines: []});
    expect(docPopups(vehicle)).toEqual(['details', 'receipt', 'history']);
    expect(docPopups(order())).toEqual(['items', 'account', 'pdf', 'history']);
    expect(docFace(vehicle, 'ar')[0][0]).toBe('المركبة');
  });

  it('opens ERP pages with the Messenger session', () => {
    expect(docPdfUrl(order())).toBe(
      'https://dmgroup.frappe.cloud/api/method/frappe.utils.print_format.download_pdf?doctype=Sales%20Order&name=SO-DM-2026-19483&no_letterhead=0&sid=s1',
    );
    expect(receiptUrl('/private/files/r.jpg')).toBe('https://dmgroup.frappe.cloud/private/files/r.jpg?sid=s1');
    expect(receiptUrl(null)).toBe('');
  });

  it('decides through durar_doc_approval_decide, and a reject needs a reason', async () => {
    mockErpCall.mockResolvedValue({message: {state: 'Sent Back by CEO'}});
    await decideDocument(order(), 'CEO Reject', '  Wrong customer ');
    expect(mockErpCall.mock.calls[0]).toEqual([
      'durar_doc_approval_decide',
      {doctype: 'Sales Order', name: 'SO-DM-2026-19483', action: 'CEO Reject', reason: 'Wrong customer'},
      's1',
    ]);
    await expect(decideDocument(order(), 'Reject', '  ')).rejects.toThrow('Write the reason first.');
    expect(mockErpCall).toHaveBeenCalledTimes(1);
  });

  it("passes ERP's refusal on with its status", async () => {
    mockErpCall.mockRejectedValue(Object.assign(new Error('From 25000 SAR the CEO approves.'), {status: 417}));
    await expect(decideDocument(order(), 'Approve')).rejects.toMatchObject({message: 'From 25000 SAR the CEO approves.'});
  });
});
