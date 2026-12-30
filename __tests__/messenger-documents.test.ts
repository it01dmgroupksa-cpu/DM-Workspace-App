import {beforeEach, describe, expect, it, jest} from '@jest/globals';

const mockErpCall = jest.fn<(...args: any[]) => Promise<any>>();
jest.mock('../src/messenger/session', () => ({
  currentSession: () => ({sid: 's1', user: 'info@dm.sa'}),
  erpCall: (...args: any[]) => mockErpCall(...args),
}));
import {
  costSheetUrl,
  erpDocUrl,
  decideDocument,
  docCostSheets,
  docActions,
  docFace,
  docItems,
  docFoldLine,
  lineKg,
  itemsView,
  docPdfUrl,
  docPayments,
  docPopups,
  vehicleTotals,
  vehicleTotalsView,
  requesterHistory,
  docReceivable,
  docState,
  docTitle,
  isDocumentApproval,
  paymentView,
  receivableUrl,
  receivableView,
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
  approvals: {division: {user: 'huda@dm.sa', name: 'Huda Saleh'}, divisionOn: '2026-12-01 09:12:00'},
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
    expect(docActions(order(), 'huda@dm.sa')).toEqual([]);
    expect(docActions(order({state: 'Approved', actors: {'CEO Reject': ['info@dm.sa']}}), 'info@dm.sa')).toEqual(['CEO Reject']);
    expect(docActions(order(), null)).toEqual([]);
  });

  it('keeps the face short, with weighed lines and overdue in red', () => {
    const face = docFace(order());
    expect(face.map(r => r[0])).toEqual(['Customer', 'Total', 'Weight', 'Terms', 'Overdue', 'Approved by']);
    expect(face[1][1]).toBe('42,320.00 SAR before VAT'); // an older card without netTotal shows its total
    expect(face[2][1]).toBe('7,982.52 kg · 1 of 2 lines weighed');
    expect(face[3][1]).toBe('Credit 15 Days · due 16 Dec');
    expect(face[4][2]).toBe(true);
    expect(face[5][1]).toBe('Huda Saleh · 1 Dec 09:12');
  });

  it('shows a foreign-currency total with its SAR value', () => {
    const face = docFace(order({doctype: 'Purchase Order', currency: 'USD', total: 20000, baseTotal: 75100}));
    expect(face[1]).toEqual(['Total', '20,000.00 USD before VAT · ≈ 75,100.00 SAR']);
  });

  it('shows the salesperson and the amount before VAT', () => {
    const face = docFace(order({netTotal: 36800, salesPerson: 'Imran Khan'}));
    expect(face[1]).toEqual(['Salesperson', 'Imran Khan']);
    expect(face[2]).toEqual(['Total', '36,800.00 SAR before VAT']);
  });

  it('says why an approved card can no longer be rejected', () => {
    const face = docFace(order({state: 'Approved', rejectBlocked: 'delivered', actors: {}}));
    expect(face[face.length - 1]).toEqual(['Reject', 'Not possible any more: already delivered']);
    expect(docState(order({state: 'Approved', approvals: {ceo: {user: 'info@dm.sa', name: 'Samiulla'}}})).label).toBe('Approved by the CEO');
    expect(docState(order({state: 'Sent Back by CEO'}))).toEqual({label: 'Rejected by the CEO', tone: 'no'});
  });

  it('an order the CEO rejected after approval names its copy, and the copy says what it replaces', () => {
    const approvals = {sentBack: {user: 'info@dm.sa', name: 'Samiulla'}, sentBackOn: '2026-12-03 10:00:00'};
    const old = docFace(order({state: 'Sent Back by CEO', note: 'Wrong rate', sentBackAs: 'SO-DM-2026-19483-1', approvals}));
    expect(old.slice(-3)).toEqual([
      ['Rejected by', 'Samiulla · 3 Dec 10:00'],
      ['Reason', 'Wrong rate'],
      ['Now', 'SO-DM-2026-19483-1, waiting for approval again'],
    ]);
    const copy = docFace(order({name: 'SO-DM-2026-19483-1', state: 'Pending Division Approval', amendedFrom: 'SO-DM-2026-19483', approvals}));
    expect(copy[copy.length - 1]).toEqual(['Replaces', 'SO-DM-2026-19483']);
  });

  it('shows vehicle popups and Arabic wording', () => {
    const vehicle = order({doctype: 'Vehicle Expense Request', vehicle: {plate: '1412 KTR', category: 'Maintenance', receipt: '/private/files/r.jpg'}, lines: []});
    expect(docPopups(vehicle)).toEqual(['details', 'receipt', 'expenses', 'history']);
    expect(docFace(vehicle, 'ar')[0][0]).toBe('المركبة');
  });

  it('shows a GMR on today\'s steps and a credit note request as plain request cards', () => {
    const gmr = order({
      doctype: 'Materials Service General Request Form', name: 'GMR-26-21800', state: 'Pending First Approval', partyName: null, division: null,
      total: 3450, account: null, approvals: {}, lines: [], totalKg: null,
      request: {type: 'IT Related Requests', subject: 'Laptop', details: 'Laptop: 1 Nos x 3450 = 3450 SAR', attachment: '/files/quote.png'},
    });
    expect(docTitle(gmr)).toBe('General request');
    expect(docTitle({...gmr, vehicle: {plate: '1412'}}, 'ar')).toBe('طلب مركبة');
    expect(docFace(gmr)).toEqual([['Type', 'IT Related Requests'], ['Request', 'Laptop'], ['Amount', '3,450.00 SAR']]);
    expect(docPopups(gmr)).toEqual(['details', 'receipt', 'pdf', 'requests']);
    expect(docState(gmr).label).toBe('Waiting for the first approval');
    const cn = order({
      doctype: 'Credit Note Request - Sales Return', name: 'CR-DM-2026-00818', state: 'Pending Approval by CEO', partyName: 'Al-Bawani',
      division: null, total: 5307.25, approvals: {}, lines: [], totalKg: null,
      request: {reference: 'SINV-DM-2026-24589', reasons: 'Material rejected'},
    });
    expect(docTitle(cn, 'ar')).toBe('طلب إشعار دائن');
    expect(docFace(cn).slice(0, 4)).toEqual([['Customer', 'Al-Bawani'], ['Amount', '5,307.25 SAR'], ['Why', 'Material rejected'], ['For', 'SINV-DM-2026-24589']]);
    expect(docPopups(cn)).toEqual(['details', 'account', 'pdf', 'history']);
    expect(docState({...cn, state: 'cancelled'}).tone).toBe('no');
  });

  it('shows a Material Request without an amount, with Hold for the people ERP names', () => {
    const mr = order({
      doctype: 'Material Request', name: 'MR-DM-2026-02332', state: 'Pending', partyName: null, division: null, total: 0,
      account: null, approvals: {}, lines: [], lineCount: 2, totalKg: null,
      actors: {Approve: ['info@x'], Hold: ['info@x'], Reject: ['info@x']},
      request: {type: 'Purchase · Local', subject: 'Cotton rope', reference: 'SO-DM-2026-19602', reasons: 'Sales Order'},
    });
    expect(docTitle(mr)).toBe('Material request');
    expect(docTitle(mr, 'ar')).toBe('طلب مواد');
    expect(docState(mr).label).toBe('Waiting for approval');
    expect(docFace(mr)).toEqual([['Type', 'Purchase · Local'], ['Request', 'Cotton rope'], ['Items', '2 lines'], ['Why', 'Sales Order'], ['For', 'SO-DM-2026-19602']]);
    expect(docActions(mr, 'info@x')).toEqual(['Approve', 'Hold', 'Reject']);
    expect(docState({...mr, state: 'On-Hold'}, 'ar').label).toBe('معلّق');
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
    await decideDocument({...order(), modified: '2026-12-22 10:05:00.123456'}, 'CEO Reject', '  Wrong customer ');
    expect(mockErpCall.mock.calls[0]).toEqual([
      'durar_doc_approval_decide',
      {doctype: 'Sales Order', name: 'SO-DM-2026-19483', action: 'CEO Reject', reason: 'Wrong customer', modified: '2026-12-22 10:05:00.123456'},
      's1',
    ]);
    await expect(decideDocument(order(), 'Reject', '  ')).rejects.toThrow('Write the reason first.');
    expect(mockErpCall).toHaveBeenCalledTimes(1);
  });

  it("a sales order finds its quotation's cost calculators; a quotation looks up its own", async () => {
    mockErpCall.mockReset();
    mockErpCall
      .mockResolvedValueOnce({message: [{prevdoc_docname: 'Q-1'}, {prevdoc_docname: 'Q-1'}, {prevdoc_docname: null}, {prevdoc_docname: 'Q-2'}]})
      .mockResolvedValueOnce({message: []})
      .mockResolvedValueOnce({
        message: {
          sheets: [{name: 'QCC-26-1', quotation_name: 'Q-1', modified: '2026-12-05 15:31:23'}],
          rows: [{name: 'Tower', code: '41003686', qty: 200, rate: 2800, amount: 560000, valuation: 2880, cost: 576000, profit: -16000, markup: 102.857}],
          totals: {kg: 40000, costPerKg: 14.4},
        },
      });
    await expect(docCostSheets(order())).resolves.toEqual({
      quotations: ['Q-1', 'Q-2'],
      sheets: [{name: 'QCC-26-1', quotation_name: 'Q-1', modified: '2026-12-05 15:31:23'}],
      rows: [{name: 'Tower', code: '41003686', qty: 200, rate: 2800, amount: 560000, valuation: 2880, cost: 576000, profit: -16000, markup: 102.857}],
      totals: {kg: 40000, costPerKg: 14.4},
    });
    expect(mockErpCall.mock.calls).toEqual([
      ['frappe.client.get_list', {doctype: 'Sales Order Item', parent: 'Sales Order', filters: {parent: 'SO-DM-2026-19483'}, fields: ['prevdoc_docname'], limit_page_length: 0}, 's1'],
      ['frappe.client.get_list', {doctype: 'Quotation', filters: [['name', 'in', ['Q-1', 'Q-2']], ['amended_from', 'is', 'set']], fields: ['amended_from'], limit_page_length: 20}, 's1'],
      ['durar_cost_calculator', {quotations: '["Q-1","Q-2"]'}, 's1'],
    ]);
    mockErpCall.mockReset();
    mockErpCall.mockResolvedValueOnce({message: [{amended_from: 'Q-DM-2026-32000'}]}).mockResolvedValueOnce({message: []}).mockResolvedValueOnce({message: []});
    // An amended quotation also finds the calculator made for the one it replaced.
    await expect(docCostSheets({doctype: 'Quotation', name: 'Q-DM-2026-32322-1'})).resolves.toEqual({quotations: ['Q-DM-2026-32322-1', 'Q-DM-2026-32000'], sheets: [], rows: [], totals: {}});
    expect(mockErpCall).toHaveBeenCalledTimes(3);
    mockErpCall.mockReset();
    mockErpCall.mockResolvedValueOnce({message: [{prevdoc_docname: ''}]});
    await expect(docCostSheets(order())).resolves.toEqual({quotations: [], sheets: [], rows: [], totals: {}});
    expect(mockErpCall).toHaveBeenCalledTimes(1); // no quotation: nothing more to ask
    expect(costSheetUrl('QCC-26-00286')).toBe('https://dmgroup.frappe.cloud/app/quotation-cost-calculator/QCC-26-00286');
  });

  it("items show every line in full from ERP's item table", async () => {
    // SO-DM-2026-19606's line as ERP has it (weight unit "Gram", as set on the item).
    const row = {
      item_code: '11009834', item_name: 'U-head Adj. Jack 760 mm - 8mm', description: '<div><p>U-head Adj. Jack 760 mm - 8mm</p></div>',
      delivery_date: '2026-12-10', qty: 1509, uom: 'PCS', stock_uom: 'PCS', stock_qty: 1509, price_list_rate: 35, rate: 35,
      amount: 52815, net_amount: 52815, tax_rate: 15, tax_amount: 7922.25, total_amount: 60737.25, valuation_rate: 22.32,
      gross_profit: 19134.12, total_weight: 7092.3, weight_uom: 'Gram', warehouse: '31 DM STORE - DMG', actual_qty: 1029,
      prevdoc_docname: 'Q-DM-2026-33102', delivered_qty: 0,
    };
    mockErpCall.mockResolvedValueOnce({message: {items: [row, {item_code: 'X', item_name: 'Fittings', qty: 2, uom: 'Box', stock_uom: 'PCS', stock_qty: 24, price_list_rate: 50, rate: 40, discount_percentage: 20, amount: 80, net_amount: 80, tax_rate: 15, tax_amount: 12, total_amount: 92, delivered_qty: 1}]}});
    const v = await docItems(order());
    expect(mockErpCall).toHaveBeenCalledWith('frappe.client.get', {doctype: 'Sales Order', name: 'SO-DM-2026-19483'}, 's1');
    expect(v.lines[0]).toEqual({
      code: '11009834', name: 'U-head Adj. Jack 760 mm - 8mm', brand: '', isSet: false, description: '', date: '2026-12-10', qty: 1509, uom: 'PCS',
      stockQty: null, stockUom: 'PCS', listRate: null, discount: null, rate: 35, amount: 52815, vatRate: 15, vat: 7922.25,
      total: 60737.25, kg: 7.0923, perKg: 7446.809, warehouse: '31 DM STORE - DMG', inStock: 1029, cost: 22.32,
      profit: 19134.12, margin: 36.2, lastBuy: null, done: null, quotation: 'Q-DM-2026-33102',
    });
    expect(v.lines[1]).toMatchObject({stockQty: 24, listRate: 50, discount: 20, kg: null, perKg: null, cost: null, profit: null, done: 1});
    expect(v).toMatchObject({amount: 52895, vat: 7934.25, total: 60829.25, kg: 7.09, weighed: 1, profit: 19134.12, margin: 36.2});
    // A purchase order: required-by date, last purchase rate and received quantity.
    const po = itemsView([{item_code: 'P', qty: 10, uom: 'Kg', rate: 5, amount: 50, schedule_date: '2026-12-20', last_purchase_rate: 4.5, received_qty: 4, total_weight: 10, weight_uom: 'Kg'}], 'Purchase Order');
    expect(po.lines[0]).toMatchObject({date: '2026-12-20', lastBuy: 4.5, done: 4, perKg: 5, quotation: ''});
    expect(po.profit).toBeNull();
  });

  it('items show the brand, each set with its parts, and sets + accessories totals with per kg', () => {
    const AL = 'Aluminium Scaffolding';
    const KF = 'Korean Frame';
    const v = itemsView(
      [
        {item_code: '41000648', item_name: 'Aluminium Scaffolding 0.80 X 1.80', brand: AL, qty: 1, uom: 'SET', stock_uom: 'SET', net_amount: 7840, total_weight: 0},
        {item_code: '41001108', item_name: 'Ladder Frame', brand: AL, qty: 4, uom: 'PCS', net_amount: 0, total_weight: 26, weight_uom: 'Kg'},
        {item_code: '41001109', item_name: 'Span Frame', brand: AL, qty: 4, uom: 'PCS', net_amount: 0, total_weight: 21, weight_uom: 'Kg'},
        {item_code: '11000068', item_name: 'DM - Korean Frame 2.0 MM Blue-Set', brand: KF, qty: 10, uom: 'SET', stock_uom: 'SET', net_amount: 2300, total_weight: 230, weight_uom: 'Kg'},
        {item_code: '11000019', item_name: 'Base Jack 33 OD', brand: KF, qty: 20, uom: 'PCS', net_amount: 400, total_weight: 57.24, weight_uom: 'Kg'},
        {item_code: '11000141', item_name: 'Walk Board Ordinary 1.00 MTR', brand: KF, qty: 10, uom: 'PCS', net_amount: 300, total_weight: 0},
      ],
      'Quotation',
    );
    expect(v.setOf).toEqual([0, 0, 0, 1, null, null]);
    expect(v.sets.map(x => [x.name, x.parts, x.kg, x.perKg, x.kgPerSet, x.pricePerSet])).toEqual([
      ['Aluminium Scaffolding 0.80 X 1.80', 2, 47, 166.809, 47, 7840],
      ['DM - Korean Frame 2.0 MM Blue-Set', 0, 230, 10, 23, 230],
    ]);
    expect(v.brands.map(b => [b.brand, b.lines, b.sets, b.amount, b.kg, b.perKg, b.unweighed])).toEqual([
      [AL, 3, 1, 7840, 47, 166.809, 0],
      [KF, 3, 10, 3000, 287.24, 9.4, 1],
    ]);
    expect(v.totals).toEqual({
      sets: {amount: 10140, kg: 277, perKg: 36.606, unweighed: 0},
      accessories: {amount: 700, kg: 57.24, perKg: 6.988, unweighed: 1},
      all: {amount: 10840, kg: 334.24, perKg: 31.534, unweighed: 1},
    });
    expect(v.lines[1].perKg).toBeNull(); // an unpriced part has no per kg of its own
    const plain = itemsView([{item_code: 'T', brand: 'Cuplock Scaffolding', qty: 2, uom: 'PCS', net_amount: 64, total_weight: 13, weight_uom: 'Kg'}], 'Quotation');
    expect(plain.totals).toBeNull();
    expect(plain.brands[0]).toMatchObject({brand: 'Cuplock Scaffolding', perKg: 4.923});
  });

  it('the Kg column is one piece; a set and its parts keep the full weight', () => {
    expect(lineKg({kg: 4924, qty: 200}, false)).toBe(24.62);
    expect(lineKg({kg: 26, qty: 4}, true)).toBe(26);
    expect(lineKg({kg: null, qty: 4}, false)).toBeNull();
    expect(lineKg({kg: 26, qty: 0}, false)).toBe(26);
  });

  it('a quotation approved by the price list says so', () => {
    const a = order({
      doctype: 'Quotation', state: 'Approved', approvals: {}, autoApproved: 'Riyadh: SCH40-GPE 4.75/kg (minimum 4.75)',
      history: [{state: 'Approved automatically', by: null, at: '2026-12-24 10:00:00'}],
    });
    expect(docFace(a).find(r => r[0] === 'Approved')?.[1]).toBe('Automatically, by the CSD price list. Riyadh: SCH40-GPE 4.75/kg (minimum 4.75)');
    expect(docFoldLine(a)).toMatch(/the CSD price list · 24 Dec 10:00$/);
  });

  it('offers the cost calculator, receivable and payments on sales orders and quotations only', () => {
    expect(docPopups(order())).toEqual(['items', 'receivable', 'pdf', 'cost', 'payments']);
    expect(docPopups(order({doctype: 'Quotation'}))).toEqual(['items', 'receivable', 'pdf', 'cost', 'payments']);
    expect(docPopups(order({doctype: 'Purchase Order'}))).toEqual(['items', 'account', 'pdf', 'history']);
  });

  it("receivable runs ERP's Accounts Receivable for the card's customer only, directly", async () => {
    const row = (over: Record<string, unknown>) => ({
      posting_date: '2026-10-01', voucher_type: 'Sales Invoice', voucher_no: 'SINV-1', due_date: '2026-10-31', invoiced: 1000, outstanding: 1000, age: 70,
      range1: 0, range2: 0, range3: 1000, range4: 0, range5: 0, currency: 'SAR', ...over,
    });
    mockErpCall.mockReset();
    mockErpCall.mockResolvedValueOnce({
      message: {
        result: [
          row({}),
          row({voucher_no: 'SINV-2', posting_date: '2026-12-01', age: 9, range1: 500, range3: 0, invoiced: 500, outstanding: 500}),
          row({voucher_type: 'Payment Entry', voucher_no: 'RV-9', invoiced: 0, outstanding: -200, age: 38, range2: -200, range3: 0}),
          ['', '', 1300], // ERP's total row
        ],
      },
    });
    const a = order({company: 'Durar Masagh Trading Company'});
    const v = await docReceivable(a, '2026-12-10');
    expect(mockErpCall.mock.calls).toEqual([
      [
        'frappe.desk.query_report.run',
        {
          report_name: 'Accounts Receivable',
          ignore_prepared_report: 1,
          filters: {company: 'Durar Masagh Trading Company', report_date: '2026-12-10', party_type: 'Customer', party: ['CUST-1'], ageing_based_on: 'Posting Date', range1: 30, range2: 60, range3: 90, range4: 120},
        },
        's1',
      ],
    ]);
    expect(v?.total).toBe(1300);
    expect(v?.buckets).toEqual([500, -200, 1000, 0, 0]);
    expect(v?.rows.map(r => r.name)).toEqual(['SINV-1', 'RV-9', 'SINV-2']); // oldest first
    expect(receivableUrl(a, '2026-12-10')).toBe(
      'https://dmgroup.frappe.cloud/app/query-report/Accounts%20Receivable?company=Durar%20Masagh%20Trading%20Company&report_date=2026-12-10&party_type=Customer&party=CUST-1&ageing_based_on=Posting%20Date&range1=30&range2=60&range3=90&range4=120',
    );
    expect(receivableView([], '2026-12-10')).toEqual({today: '2026-12-10', currency: 'SAR', total: 0, buckets: [0, 0, 0, 0, 0], rows: []});
    mockErpCall.mockReset();
    await expect(docReceivable(order({account: null}))).resolves.toBeNull(); // no customer: ERP is not asked
    expect(mockErpCall).not.toHaveBeenCalled();
  });

  it('payments list the receipts and how many days after the invoice the customer pays on average', async () => {
    const pe = [
      {name: 'RV-3', posting_date: '2026-11-02', paid_amount: 5000, mode_of_payment: 'Bank Transfer', ref_doctype: 'Sales Invoice', ref_name: 'SINV-A', allocated: 3000},
      {name: 'RV-3', posting_date: '2026-11-02', paid_amount: 5000, mode_of_payment: 'Bank Transfer', ref_doctype: 'Sales Invoice', ref_name: 'SINV-B', allocated: 1000},
      {name: 'RV-2', posting_date: '2026-10-01', paid_amount: 800, mode_of_payment: null, ref_doctype: null, ref_name: null, allocated: null},
      {name: 'RV-1', posting_date: '2025-06-01', paid_amount: 9999, mode_of_payment: 'Cash', ref_doctype: 'Sales Invoice', ref_name: 'SINV-OLD', allocated: 9999},
    ];
    mockErpCall.mockReset();
    mockErpCall.mockResolvedValueOnce({message: pe}).mockResolvedValueOnce({
      message: [
        {name: 'SINV-A', posting_date: '2026-10-03'},
        {name: 'SINV-B', posting_date: '2026-11-12'},
      ],
    });
    const v = await docPayments(order({company: 'DM'}), '2026-12-10');
    expect(mockErpCall.mock.calls[0][1].filters).toEqual([
      ['party_type', '=', 'Customer'],
      ['party', '=', 'CUST-1'],
      ['docstatus', '=', 1],
      ['payment_type', '=', 'Receive'],
      ['company', '=', 'DM'],
    ]);
    // Only invoices paid in the last 12 months are looked up.
    expect(mockErpCall.mock.calls[1]).toEqual([
      'frappe.client.get_list',
      {doctype: 'Sales Invoice', filters: [['name', 'in', ['SINV-A', 'SINV-B']]], fields: ['name', 'posting_date'], limit_page_length: 0},
      's1',
    ]);
    // SINV-A paid 30 days after its date (3000); SINV-B paid before its date counts 0 (1000): 90000 / 4000 = 22.5 → 23.
    expect(v).toMatchObject({avgDays: 23, invoices: 2, since: '2025-12-10', more: false});
    expect(v?.payments.map(p => [p.name, p.amount, p.refs])).toEqual([
      ['RV-3', 5000, ['SINV-A', 'SINV-B']],
      ['RV-2', 800, []],
      ['RV-1', 9999, ['SINV-OLD']],
    ]);
    expect(paymentView([pe[3]], [], '2026-12-10').avgDays).toBeNull();
    const many = paymentView(Array.from({length: 35}, (_, i) => ({name: `RV-${i}`, posting_date: '2026-01-01', paid_amount: 1})), [], '2026-12-10');
    expect([many.payments.length, many.more]).toEqual([30, true]);
  });

  it("passes ERP's refusal on with its status", async () => {
    mockErpCall.mockRejectedValue(Object.assign(new Error('From 25000 SAR the CEO approves.'), {status: 417}));
    await expect(decideDocument(order(), 'Approve')).rejects.toMatchObject({message: 'From 25000 SAR the CEO approves.'});
  });
  it("a vehicle's Expenses add this year and last month, without rejected requests", async () => {
    mockErpCall.mockResolvedValueOnce({
      message: [
        {name: 'GMR-3', date: '2026-11-20', description_req: '1412 ABC - Tyres', custom_approval_amount: 800, workflow_state: 'Approved'},
        {name: 'GMR-2', date: '2026-11-02', description_req: '1412 ABC - Oil', total_amount: 'SAR 150.50', workflow_state: 'Approved'},
        {name: 'GMR-4', date: '2026-11-05', description_req: '1412 ABC - Battery', custom_approval_amount: 400, workflow_state: 'Rejected'},
        {name: 'GMR-1', date: '2026-03-01', description_req: '1412 ABC - Service', custom_approval_amount: 1000, workflow_state: 'Approved'},
      ],
    });
    const v = await vehicleTotals(order({name: 'GMR-9', vehicle: {plate: 'x', expenses: {plate: '1412 ABC', rows: []}}} as any), '2026-12-15');
    expect(mockErpCall.mock.calls.at(-1)?.[1]).toMatchObject({filters: [['description_req', 'like', '1412 ABC %'], ['docstatus', '=', 1], ['date', '>=', '2026-01-01'], ['name', '!=', 'GMR-9']]});
    expect([v?.ytd, v?.lastMonth, v?.lastMonthCount]).toEqual([1950.5, 950.5, 2]);
    expect(vehicleTotalsView([{name: 'A', date: '2025-12-10', custom_approval_amount: 50}], 'P', '2026-01-05').lastMonth).toBe(50);
  });
  it("a general request's Request history lists the employee's earlier requests", async () => {
    mockErpCall.mockResolvedValueOnce({message: [{name: 'GMR-5', date: '2026-11-01', request_type: 'IT', description_req: 'Mouse', total_amount: '45', workflow_state: 'Approved'}]});
    const rows = await requesterHistory(order({doctype: 'Materials Service General Request Form', name: 'GMR-9', owner: {user: 'it@x', name: 'IT'}} as any));
    expect(mockErpCall.mock.calls.at(-1)?.[1]).toMatchObject({filters: [['owner', '=', 'it@x'], ['name', '!=', 'GMR-9'], ['docstatus', '<', 2]]});
    expect(rows).toEqual([{name: 'GMR-5', date: '2026-11-01', type: 'IT', what: 'Mouse', amount: 45, state: 'Approved'}]);
  });
  it('letters, memos and salary changes get their own titles and rows; no amount on a letter or memo', () => {
    const plain = (over: any) => order({partyName: null, division: null, account: null, lines: [], approvals: {}, ...over} as any);
    const letter = plain({doctype: 'DM Letters', total: 0, request: {type: 'DM Trading', subject: 'No Objection Letter', reasons: 'Sponsorship', reference: 'Bader'}});
    expect(docTitle(letter)).toBe('Letter');
    expect(docFace(letter).slice(0, 4)).toEqual([['Company', 'DM Trading'], ['Subject', 'No Objection Letter'], ['Why', 'Sponsorship'], ['Asked by', 'Bader']]);
    const memo = plain({doctype: 'DM Official Memo', total: 0, request: {type: 'HR Related', subject: 'Fingerprint'}});
    expect(docFace(memo).some(([k]) => k === 'Amount')).toBe(false);
    const salary = plain({doctype: 'Salary Change', total: 5500, request: {type: 'Increase 10%', subject: 'Fay'}});
    expect(docTitle(salary)).toBe('Salary change');
    expect(docFace(salary)[2][0]).toBe('New salary');
  });
});

describe('Open in ERP', () => {
  it("links the document's desk page in ERP", () => {
    expect(erpDocUrl('Sales Order', 'SO-DM-2026-19682')).toBe('https://dmgroup.frappe.cloud/app/sales-order/SO-DM-2026-19682');
    expect(erpDocUrl('Materials Service General Request Form', 'GMR 1/2')).toBe(
      'https://dmgroup.frappe.cloud/app/materials-service-general-request-form/GMR%201%2F2',
    );
    expect(erpDocUrl('DM Official Memo', 'MEMO-1')).toBe('https://dmgroup.frappe.cloud/app/dm-official-memo/MEMO-1');
  });
});
