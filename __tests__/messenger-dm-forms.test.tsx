import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import {Alert} from 'react-native';

// The DM Forms bot: the form ERP describes, and My requests. ERP's answers are made up here.
const mockErp = jest.fn<(...a: any[]) => Promise<any>>();
const mockImage = jest.fn<(...a: any[]) => Promise<any>>();
jest.mock('../src/messenger/session', () => ({currentSession: () => ({sid: 's1'}), erpCall: (...a: any[]) => mockErp(...a)}));
jest.mock('../src/messenger/errorLog', () => ({logError: jest.fn()}));
jest.mock('@react-native-community/datetimepicker', () => 'DateTimePicker');
jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: async () => ({granted: true}),
  launchImageLibraryAsync: (...a: any[]) => mockImage(...a),
}));
jest.mock('expo-document-picker', () => ({}));
jest.mock('../src/twoFactor', () => ({deviceLang: () => 'en'}));

import {FormsSheet, NewFormSheet} from '../src/messenger/components/DmFormSheets';
import {canCheck, missingFields, readDmForms, shownValues, word, type DmForm} from '../src/messenger/dmForms';
import {docPopups, docTitle} from '../src/messenger/documents';
import {setLanguageForTests} from '../src/messenger/i18n';

const leave: DmForm = {
  id: 'leave', title: 'Leave', title_ar: 'إجازة', hint: 'For yourself.', check: 1,
  fields: [
    {key: 'leave_type', type: 'choice', label: 'Leave type', label_ar: 'نوع الإجازة', required: 1, options: [{value: 'Sick Leave', label: 'Sick Leave'}, {value: 'Annual', label: 'Annual'}]},
    {key: 'from_date', type: 'date', label: 'First day', required: 1},
    {key: 'half_day', type: 'check', label: 'Half day'},
    {key: 'half_day_date', type: 'date', label: 'Which day', show_if: {key: 'half_day', value: 1}},
    {key: 'reason', type: 'longtext', label: 'Reason', required: 1},
    {key: 'later', type: 'something-new', label: 'A newer field'},
    {key: 'file', type: 'file', label: 'Photo or PDF'},
  ],
};
jest.setTimeout(30_000); // the first render loads the screen's modules
let r: ReactTestRenderer;
let answers: Record<string, any>;
const onClose = jest.fn();
const alerts = () => (Alert.alert as unknown as jest.Mock).mock.calls as any[][];
const sent = (action: string) => mockErp.mock.calls.map(c => c[1]).filter(a => a.action === action);
const shows = (text: string) => r.root.findAll(x => [x.props.children].flat().join('') === text).length > 0;
const press = async (text: string) => {
  let x: any = r.root.findAll(y => [y.props.children].flat().join('') === text)[0];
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
// Taps the first empty date (iPhone: today, then its compact picker) and picks a day in the picker.
const pickDay = async (day: string) => {
  await press('Choose a day');
  const [y, m, d] = day.split('-').map(Number);
  const picker = r.root.findAllByType('DateTimePicker' as any).at(-1)!;
  await act(async () => picker.props.onChange({type: 'set'}, new Date(y, m - 1, d)));
};

beforeEach(() => {
  jest.clearAllMocks();
  setLanguageForTests('en');
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  answers = {forms: {forms: [leave]}, check: {ok: 1, text: '1 day · balance now 12'}, submit: {name: 'HR-LAP-1', state: 'Pending First Approval'}};
  mockErp.mockImplementation(async (_m, args) => {
    const a = answers[args.action];
    if (a instanceof Error) throw a;
    return {message: a};
  });
});
afterEach(async () => {
  await act(async () => r?.unmount());
  setLanguageForTests('en');
});

describe('small rules', () => {
  it('reads the bootstrap, and ERP words in the language of the person', () => {
    expect(readDmForms({conversationId: 'c', bot: 'x'})).toEqual({conversationId: 'c'});
    expect(readDmForms(undefined)).toBeNull();
    setLanguageForTests('ar');
    expect([word(leave, 'title'), word(leave, 'hint')]).toEqual(['إجازة', 'For yourself.']);
  });
  it('sends only the fields that show, and asks for days before the texts are there', () => {
    const v = {leave_type: 'Annual', from_date: '2026-12-29', half_day_date: '2026-12-29', reason: ' x '};
    expect(shownValues(leave, v)).toEqual({leave_type: 'Annual', from_date: '2026-12-29', half_day: 0, reason: 'x', later: ''});
    expect(shownValues(leave, {...v, half_day: 1}).half_day_date).toBe('2026-12-29');
    expect(missingFields(leave, {...v, reason: ' '}).map(f => f.key)).toEqual(['reason']);
    expect(canCheck(leave, {...v, reason: ''})).toBe(true);
    expect(canCheck(leave, {...v, from_date: ''})).toBe(false);
  });
  it('a leave card has its own title, and Attachment only with a file', () => {
    const a: any = {kind: 'document', doctype: 'Leave Application', name: 'HR-LAP-1', state: 'Approved', request: {type: 'Sick Leave', attachment: null}};
    expect([docTitle(a, 'en'), docTitle(a, 'ar')]).toEqual(['Leave request', 'طلب إجازة']);
    expect(docPopups(a)).not.toContain('receipt');
    expect(docPopups({...a, request: {attachment: '/private/files/r.pdf'}})).toContain('receipt');
  });
});

describe('New request', () => {
  it('fills in the form, shows the days, and a retry keeps the same id', async () => {
    await open(<NewFormSheet onClose={onClose} />);
    expect(shows('Leave') && shows('A newer field (optional)')).toBe(true);
    await press('Send request');
    expect(shows('Fill in: Leave type')).toBe(true);
    await press('Sick Leave');
    await pickDay('2026-12-29');
    await act(async () => new Promise(ok => setTimeout(ok, 450)));
    expect(shows('1 day · balance now 12')).toBe(true);
    await type('Reason', 'Flu');
    answers.submit = new Error('No connection');
    await press('Send request');
    expect(shows('No connection')).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    answers.submit = {name: 'HR-LAP-1'};
    await press('Send request');
    const [a, b] = sent('submit');
    expect(b.client_id).toBe(a.client_id);
    expect(b.form).toBe('leave');
    expect(JSON.parse(b.values)).toEqual({leave_type: 'Sick Leave', from_date: '2026-12-29', half_day: 0, reason: 'Flu', later: ''});
    expect(onClose).toHaveBeenCalled();
    expect(sent('check')).toHaveLength(1); // typing the reason didn't ask again
  });
  it('adds a photo, and does not throw a filled form away on a stray tap', async () => {
    await open(<NewFormSheet onClose={onClose} />);
    mockImage.mockResolvedValue({canceled: false, assets: [{uri: 'file:///a.jpg', base64: 'cGhvdG8='}]});
    await press('Add a photo or PDF');
    await act(async () => alerts()[0][2][1].onPress());
    expect(r.root.findAll(x => /^photo-\d+\.jpg$/.test(String(x.props.children))).length).toBeGreaterThan(0);
    const close = r.root.findAll(x => x.props.accessibilityLabel === 'Close' && typeof x.props.onPress === 'function')[0];
    await act(async () => close.props.onPress());
    expect(onClose).not.toHaveBeenCalled();
    expect(alerts().at(-1)![0]).toBe('Discard this request?');
  });
  it('lists the forms when there are several, and says so when there are none', async () => {
    answers.forms = {forms: [leave, {...leave, id: 'loan', title: 'Loan'}]};
    await open(<NewFormSheet onClose={onClose} />);
    await press('Loan');
    expect(shows('Reason')).toBe(true);
    await act(async () => r.unmount());
    answers.forms = {forms: []};
    await open(<NewFormSheet onClose={onClose} />);
    expect(shows('ERP has no form you can send here. Ask HR.')).toBe(true);
  });
});

it('My requests: Withdraw only where ERP allows it, after asking', async () => {
  const row = {form: 'leave', form_title: 'Leave', name: 'HR-LAP-1', title: 'Annual', from: '2026-12-29', to: '2026-12-29', days: '1', state: 'Approved', tone: 'ok', can_withdraw: 0};
  answers.history = {requests: [row]};
  await open(<FormsSheet onClose={onClose} />);
  expect(shows('Approved')).toBe(true);
  expect(shows('Withdraw')).toBe(false);
  await act(async () => r.unmount());
  answers.history = {requests: [{...row, state: 'Waiting', tone: 'wait', can_withdraw: 1}]};
  answers.withdraw = new Error('This request has already been looked at');
  await open(<FormsSheet onClose={onClose} />);
  await press('Withdraw');
  expect(sent('withdraw')).toEqual([]);
  await act(async () => alerts()[0][2][1].onPress());
  expect(sent('withdraw')).toEqual([{action: 'withdraw', form: 'leave', name: 'HR-LAP-1'}]);
  expect(shows('This request has already been looked at')).toBe(true);
});

it('sends a handover question from My requests', async () => {
  answers.history = {requests: [{form: 'handover', name: 'TH-1', title: 'From Ali', tone: 'wait', state: 'Waiting', actions: [{id: 'question', label: 'Ask a question', ask: 'What is not clear?'}]}]};
  await open(<FormsSheet onClose={onClose} />);
  await press('Ask a question');
  await type('What is not clear?', 'Which keys?');
  await press('Send');
  expect(sent('act')).toEqual([{action: 'act', form: 'handover', name: 'TH-1', act: 'question', text: 'Which keys?'}]);
});
