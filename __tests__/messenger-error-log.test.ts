import AsyncStorage from '@react-native-async-storage/async-storage';

jest.mock('expo-updates', () => ({updateId: 'upd-123'}), {virtual: true});
jest.mock('expo-application', () => ({nativeApplicationVersion: '1.3'}), {virtual: true});

// errorLog keeps module state: a fresh copy per test.
function fresh() {
  let mod: typeof import('../src/messenger/errorLog');
  jest.isolateModules(() => {
    mod = require('../src/messenger/errorLog');
  });
  return mod!;
}
const sent = () => (global.fetch as jest.Mock).mock.calls.map(([url, init]) => ({url, body: JSON.parse(init.body)}));

beforeEach(async () => {
  await AsyncStorage.clear();
  global.fetch = jest.fn(async () => ({ok: true, status: 200})) as any;
});

it('sends errors to the signed link with the phone, app and update, and drops them once sent', async () => {
  const log = fresh();
  log.logError('pdf', new Error('PDF could not open'), {doctype: 'Quotation', name: 'Q-1'});
  log.setErrorReportUrl('https://panel/api/messenger/v1/app-errors?t=abc');
  await log.flushErrors();
  const [first] = sent();
  expect(first.url).toBe('https://panel/api/messenger/v1/app-errors?t=abc');
  expect(first.body).toMatchObject({version: '1.3', update: 'upd-123', events: [{kind: 'pdf', message: 'PDF could not open', fatal: false, context: {doctype: 'Quotation', name: 'Q-1'}}]});
  expect(first.body.device).toMatch(/^[0-9a-f]+$/);
  (global.fetch as jest.Mock).mockClear();
  await log.flushErrors();
  expect(global.fetch).not.toHaveBeenCalled(); // nothing left
});

it('sends the same error once a minute, keeps errors while offline, and a crash goes at once', async () => {
  const log = fresh();
  log.setErrorReportUrl('https://panel/e?t=x');
  await log.flushErrors();
  (global.fetch as jest.Mock).mockImplementation(async () => {
    throw new Error('Network request failed');
  });
  log.logError('erp', new Error('ERP said 500'), {method: 'x'});
  log.logError('erp', new Error('ERP said 500'), {method: 'x'}); // the same within a minute: once
  await log.flushErrors();
  expect(JSON.parse((await AsyncStorage.getItem('durar.errorLog.queue'))!)).toHaveLength(1); // kept for later
  (global.fetch as jest.Mock).mockReset();
  (global.fetch as jest.Mock).mockImplementation(async () => ({ok: true, status: 200}));
  log.logError('crash', new Error('boom'), {}, true);
  await new Promise(r => setTimeout(r, 0));
  await log.flushErrors();
  const events = sent().flatMap(s => s.body.events);
  expect(events.map((e: any) => e.message)).toEqual(['ERP said 500', 'boom']);
  expect(events[1].fatal).toBe(true);
});

it('a crash saved before the link is known is sent on the next start', async () => {
  const before = fresh();
  before.logError('crash', new Error('died'), {}, true);
  await new Promise(r => setTimeout(r, 0));
  expect(global.fetch).not.toHaveBeenCalled(); // no link yet
  await AsyncStorage.setItem('durar.errorLog.url', 'https://panel/e?t=y');
  const after = fresh();
  await after.flushErrors();
  expect(sent()[0].body.events[0]).toMatchObject({kind: 'crash', message: 'died'});
});
