jest.mock('../src/messenger/errorLog', () => ({logError: jest.fn()}));
import {directOperation, isUseRelay, resetDirect, state, DIRECT_URL} from '../src/messenger/direct';

const reply = (status: number, body: any) => Promise.resolve({ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body)} as any);
const erpWith = (overrides: Record<string, any> = {}) =>
  jest.fn(async (_method: string, body: any) => {
    const op = body.operation;
    if (overrides[op] instanceof Error) throw overrides[op];
    if (op === 'session') return {token: 'tok-' + Math.random(), expires: Date.now() / 1000 + 600};
    if (op === 'people') return {token: 'ppl', payload: '{}'};
    return {};
  });
const err = (message: string, status: number) => Object.assign(new Error(message), {status});
async function outcome(p: Promise<unknown>) {
  try {
    return {value: await p};
  } catch (e: any) {
    return {relay: isUseRelay(e), status: e.status, message: e.message};
  }
}

beforeEach(resetDirect);

test('a direct call returns the result and rings the bell through ERP', async () => {
  const erp = erpWith();
  const fetcher = jest.fn(() => reply(200, {ok: true, result: {id: 1}, bell: {token: 'b', payload: 'p'}}));
  expect(await directOperation(erp, 'sid', 'messages.send', {text: 'hi'}, fetcher as any)).toEqual({id: 1});
  expect((fetcher.mock.calls[0] as any)[0]).toBe(DIRECT_URL);
  expect(JSON.parse((fetcher.mock.calls[0] as any)[1].body)).toEqual({operation: 'messages.send', data: {text: 'hi'}});
  await Promise.resolve();
  expect(erp.mock.calls.map((c: any) => c[1].operation)).toEqual(['session', 'bell']);
});

test('the ticket is reused while it is fresh, renewed for another session', async () => {
  const erp = erpWith();
  const fetcher = jest.fn(() => reply(200, {ok: true, result: 1}));
  await directOperation(erp, 'sid', 'bootstrap', {}, fetcher as any);
  await directOperation(erp, 'sid', 'bootstrap', {}, fetcher as any);
  expect(erp).toHaveBeenCalledTimes(1);
  await directOperation(erp, 'other', 'bootstrap', {}, fetcher as any);
  expect(erp).toHaveBeenCalledTimes(2);
});

test('people proof for operations that name employees', async () => {
  const erp = erpWith();
  const fetcher = jest.fn(() => reply(200, {ok: true, result: 1}));
  await directOperation(erp, 'sid', 'conversations.direct', {user: 'a@x'}, fetcher as any);
  expect((erp.mock.calls[1] as any)[1]).toEqual({operation: 'people', users: '["a@x"]'});
  expect(JSON.parse((fetcher.mock.calls[0] as any)[1].body).people).toEqual({token: 'ppl', payload: '{}'});
});

test('flag off (503): the relay, and the relay for the next ten minutes', async () => {
  const fetcher = jest.fn(() => reply(503, {error: 'off'}));
  expect(await outcome(directOperation(erpWith(), 'sid', 'bootstrap', {}, fetcher as any))).toMatchObject({relay: true});
  expect(await outcome(directOperation(erpWith(), 'sid', 'bootstrap', {}, fetcher as any))).toMatchObject({relay: true});
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(state.offUntil - Date.now()).toBeGreaterThan(9 * 60_000);
});

test('the script missing in ERP: the relay; the panel is never asked', async () => {
  const fetcher = jest.fn();
  const erp = erpWith({session: err('This messenger operation is not available', 403)});
  expect(await outcome(directOperation(erp, 'sid', 'bootstrap', {}, fetcher as any))).toMatchObject({relay: true});
  expect(fetcher).not.toHaveBeenCalled();
});

test('a reply that is not a ticket is never kept: the relay, and no call to the panel', async () => {
  const fetcher = jest.fn();
  const erp = jest.fn(async () => ({ok: true}));
  expect(await outcome(directOperation(erp, 'sid', 'bootstrap', {}, fetcher as any))).toMatchObject({relay: true});
  expect(state.ticket).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
  expect(state.offUntil - Date.now()).toBeGreaterThan(29 * 60_000);
});

test("ERP refusing the person (signed out): the error, so the caller signs out as with the relay", async () => {
  const erp = erpWith({session: err('Messenger is available to active employees with an ERP user', 403)});
  expect(await outcome(directOperation(erp, 'sid', 'bootstrap', {}, jest.fn() as any))).toMatchObject({relay: false, status: 403});
});

test('a 401 from the panel gets one new ticket, then the relay', async () => {
  const fetcher = jest.fn().mockReturnValueOnce(reply(401, {})).mockReturnValueOnce(reply(200, {ok: true, result: 7}));
  expect(await directOperation(erpWith(), 'sid', 'bootstrap', {}, fetcher as any)).toBe(7);
  const always = jest.fn(() => reply(401, {}));
  expect(await outcome(directOperation(erpWith(), 'sid2', 'bootstrap', {}, always as any))).toMatchObject({relay: true});
  expect(always).toHaveBeenCalledTimes(2);
});

test('statuses keep the outbox rules: refusal 417, busy 429, outage 5xx and offline 0 retry', async () => {
  expect(await outcome(directOperation(erpWith(), 's', 'messages.send', {}, (() => reply(400, {error: 'Too long'})) as any))).toMatchObject({status: 417, message: 'Too long'});
  expect(await outcome(directOperation(erpWith(), 's', 'messages.send', {}, (() => reply(429, {error: 'Busy'})) as any))).toMatchObject({status: 429});
  expect(await outcome(directOperation(erpWith(), 's', 'messages.send', {}, (() => reply(502, {})) as any))).toMatchObject({status: 502, relay: false});
  expect(state.off).toBe(true);
  resetDirect();
  const offline = jest.fn(() => Promise.reject(new TypeError('Network request failed')));
  expect(await outcome(directOperation(erpWith(), 's', 'messages.send', {}, offline as any))).toMatchObject({status: 0, relay: false});
  expect(state.off).toBe(true);
});
