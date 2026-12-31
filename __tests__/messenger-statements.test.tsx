import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import {Alert} from 'react-native';

// The Statements bot: New statement, My requests and the reviewer's card. ERP's answers are made up here.
const mockErp = jest.fn<(...a: any[]) => Promise<any>>();
const mockViewer = jest.fn<(...a: any[]) => Promise<any>>();
jest.mock('../src/messenger/session', () => ({currentSession: () => ({sid: 's&1'}), erpCall: (...a: any[]) => mockErp(...a)}));
jest.mock('../src/messenger/errorLog', () => ({logError: jest.fn()}));
jest.mock('../src/messenger/downloads', () => ({loadErpPdfViewer: (...a: any[]) => mockViewer(...a), dropErpPdf: jest.fn()}));
jest.mock('../src/messenger/components/MediaViewer', () => ({Pdf: 'Pdf'}));
jest.mock('@react-native-community/datetimepicker', () => 'DateTimePicker');
jest.mock('expo-image-picker', () => ({}));
jest.mock('../src/twoFactor', () => ({deviceLang: () => 'en'}));
jest.mock('../src/messenger/screenInsets', () => ({useScreenInsets: () => ({top: 48, bottom: 24, left: 0, right: 0})}));

import {StatementCard} from '../src/messenger/components/StatementCard';
import {NewStatementSheet, StatementsSheet} from '../src/messenger/components/StatementSheets';
import {checkText, findCustomers, isStatementCard, readStatements} from '../src/messenger/statements';

const boot = {
  today: '2026-12-27', daily_limit: 3, used_today_by_type: {'Customer Ledger': 3}, doc_types: ['Outstanding SOA', 'Customer Ledger', 'Customer Outstanding'],
  customers: [{customer: 'C1', customer_name: 'ACME Contracting'}, {customer: 'C2', customer_name: 'Beta Trading'}],
};
const approval = {
  doctype: 'SOA Request', name: 'SOA-A-1', state: 'Needs Review', documentType: 'Outstanding SOA', customer: 'C1', customerName: 'ACME', fromDate: '2026-01-01', toDate: '2026-12-27',
  note: 'Urgent', requester: {user: 'omar@x', name: 'Omar'}, matched: false, statement: 1600, receivables: 1500, difference: 100, error: '', decidedBy: null, decidedOn: '', reason: '',
};
jest.setTimeout(30_000); // the first render loads the screen's modules
let r: ReactTestRenderer;
let answers: Record<string, any>;
let n = 0;
const onClose = jest.fn();
const alert = () => (Alert.alert as unknown as jest.Mock).mock.calls as any[][];
const sent = (action: string) => mockErp.mock.calls.map(c => c[1]).filter(a => a.action === action);
const shows = (text: string) => r.root.findAll(x => [x.props.children].flat().join('') === text).length > 0;
const press = async (text: string) => {
  let x: any = r.root.findAll(y => y.props.children === text)[0];
  while (x && typeof x.props.onPress !== 'function') x = x.parent;
  expect(x).toBeTruthy();
  await act(async () => x.props.onPress());
};
const type = async (label: string, value: string) => {
  const x = r.root.findAll(y => y.props.accessibilityLabel === label && typeof y.props.onChangeText === 'function')[0];
  await act(async () => x.props.onChangeText(value));
};
const open = async (el: React.ReactElement) => {
  await act(async () => {
    r = create(el);
  });
};
const card = (over = {}) => open(<StatementCard m={{id: `m${++n}`, approval: {...approval, ...over}} as any} />);

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  answers = {bootstrap: boot, create: {status: 'Needs Review'}};
  mockErp.mockImplementation(async (_m, args) => {
    const a = answers[args.op || args.action];
    if (a instanceof Error) throw a;
    return {message: a};
  });
});
afterEach(async () => {
  await act(async () => r?.unmount());
});

describe('small rules', () => {
  it('reads the bootstrap and the card, and finds customers by any words', () => {
    expect(readStatements({conversationId: 'c', bot: 'x'})).toEqual({conversationId: 'c'});
    expect(readStatements(null)).toBeNull();
    expect(isStatementCard(approval)).toBe(true);
    expect(isStatementCard({doctype: 'SOA Request'})).toBe(false);
    expect(findCustomers(boot.customers, 'contr acme').map(c => c.customer)).toEqual(['C1']);
    expect(findCustomers(boot.customers, ' ')).toEqual([]);
    expect(checkText({...approval, matched: true} as any)).toEqual({ok: true, text: 'Matches receivables: SAR 1,500.00'});
    expect(checkText({...approval, matched: null} as any)).toBeNull();
  });
});

describe('New statement', () => {
  it('needs a customer from the list, and a retry keeps the same id', async () => {
    await open(<NewStatementSheet onClose={onClose} />);
    await press('Send request');
    expect(shows('Choose the customer from the list.')).toBe(true);
    await type('Customer', 'acme');
    await press('ACME Contracting');
    answers.create = new Error('No connection');
    await press('Send request');
    expect(shows('No connection')).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    answers.create = {status: 'Needs Review'};
    await press('Send request');
    const [a, b] = sent('create');
    expect(b).toEqual({action: 'create', client_id: a.client_id, customer: 'C1', document_type: 'Outstanding SOA', to_date: '2026-12-27', note: ''});
    expect(onClose).toHaveBeenCalled();
  });
  it('stops at the daily limit of a document, which has its own dates', async () => {
    await open(<NewStatementSheet onClose={onClose} />);
    expect(shows('You can request 3 more of this document today.')).toBe(true);
    await type('Customer', 'beta');
    await press('Beta Trading');
    await press('Customer Ledger');
    expect(shows('2026-01-01') || r.root.findAllByType('DateTimePicker' as any).length === 2).toBe(true);
    await press('Send request');
    expect(sent('create')).toEqual([]);
  });
});

it('My requests: the state and the reason, never an amount', async () => {
  answers.list = {requests: [{name: 'S1', customer: 'C1', customer_name: 'ACME', document_type: 'Customer Outstanding', from_date: '', to_date: '2026-12-27', creation: '2026-12-27 10:00:00', status: 'Rejected', review_note: 'Wrong date', invoice_outstanding: 987}]};
  await open(<StatementsSheet onClose={onClose} />);
  expect(shows('Rejected') && shows('Reason: Wrong date')).toBe(true);
  expect(JSON.stringify(r.toJSON())).not.toContain('987');
});

describe('the card', () => {
  it('Approve asks first, with the difference, and only then tells ERP', async () => {
    await card();
    expect(shows('Differs by SAR 100.00: statement SAR 1,600.00, receivables SAR 1,500.00')).toBe(true);
    await press('Approve');
    expect(alert()[0][1]).toContain('Differs by');
    expect(sent('review')).toEqual([]);
    answers.approve = {status: 'Approved'};
    await act(async () => alert()[0][2][1].onPress());
    expect(sent('review')).toEqual([{action: 'review', name: 'SOA-A-1', op: 'approve', note: ''}]);
    expect(shows('Approve')).toBe(false);
  });
  it('an approval ERP could not finish says why and keeps the buttons', async () => {
    await card();
    await press('Approve');
    answers.approve = {status: 'Failed', error: 'PDF failed'};
    await act(async () => alert()[0][2][1].onPress());
    expect(alert()[1]).toEqual(['Not done', 'PDF failed']);
    expect(shows('Approve')).toBe(true);
  });
  it('Reject needs a reason', async () => {
    await card();
    await press('Reject');
    const confirm = () => r.root.findAll(x => x.props.accessibilityLabel === 'Reject this statement request?' && typeof x.props.onPress === 'function')[0];
    await act(async () => confirm().props.onPress());
    expect(sent('review')).toEqual([]);
    await type('Reason. Omar reads it.', 'Wrong date');
    answers.reject = {status: 'Rejected'};
    await act(async () => confirm().props.onPress());
    expect(sent('review')[0]).toMatchObject({op: 'reject', note: 'Wrong date'});
  });
  it('Open PDF shows the file ERP names', async () => {
    answers.manager_preview = {files: [{file_url: '/private/files/a b.pdf'}]};
    mockViewer.mockResolvedValue({html: '<p>', baseUrl: 'https://x'});
    await card();
    await press('Open PDF');
    expect(mockViewer.mock.calls[0][0]).toContain('/api/method/soa_api?action=manager_file&name=SOA-A-1&file=%2Fprivate%2Ffiles%2Fa%20b.pdf&sid=s%261');
    expect(r.root.findAllByType('Pdf' as any).length).toBe(1);
  });
  it('one ERP could not prepare has no Approve; a decided one folds to a line', async () => {
    await card({state: 'Failed', matched: null, error: 'No format'});
    expect(shows('ERP could not prepare it. No format')).toBe(true);
    expect(shows('Approve')).toBe(false);
    await act(async () => r.unmount());
    await card({state: 'Rejected', decidedBy: {user: 'a', name: 'Azrah'}, decidedOn: '2026-12-27 11:00:00', reason: 'Wrong date'});
    expect(shows('Reject') || shows('Open PDF')).toBe(false);
    expect(shows('Rejected')).toBe(true);
  });
});
