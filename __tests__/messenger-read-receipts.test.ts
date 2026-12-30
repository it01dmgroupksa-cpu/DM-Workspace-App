import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import {createReadReceipts} from '../src/messenger/readReceipts';

const at = (n: number) => new Date(1.7e12 + n * 1000).toISOString();
const lost = () => Object.assign(new Error('No connection.'), {status: 0});
let chats: Map<string, any>;
let send: jest.Mock<(id: string) => Promise<unknown>>;
let receipts: ReturnType<typeof createReadReceipts>;
const wait = (ms: number) => jest.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  jest.useFakeTimers();
  chats = new Map(['a', 'b'].map(id => [id, {id, unread: 0, readAt: at(5), last: {at: at(5)}}]));
  send = jest.fn<(id: string) => Promise<unknown>>().mockResolvedValue({ok: true});
  receipts = createReadReceipts({
    send,
    chat: id => chats.get(id),
    retryable: e => (e as {status?: number}).status === 0,
    backoff: () => 1000,
  });
});
afterEach(() => {
  receipts.stop();
  jest.useRealTimers();
});

describe('chats read here stay read', () => {
  it('tells the panel about every chat, also two opened quickly', async () => {
    receipts.read('a');
    receipts.read('b');
    await wait(400);
    expect(send.mock.calls).toEqual([['a'], ['b']]);
  });
  it('tries again after a lost connection, but not once an unseen message came', async () => {
    send.mockRejectedValueOnce(lost()).mockRejectedValueOnce(lost());
    receipts.read('a');
    await wait(400);
    await wait(1000);
    await wait(1000);
    expect(send).toHaveBeenCalledTimes(3);
    send.mockClear();
    send.mockRejectedValueOnce(lost());
    receipts.read('a');
    await wait(400);
    Object.assign(chats.get('a'), {unread: 1, last: {at: at(9)}});
    await wait(5000);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('keeps a chat read when the panel does not know yet, and tells it', async () => {
    const late = {id: 'a', unread: 3, mentioned: true, readAt: at(0), last: {at: at(5)}} as any;
    expect(receipts.keepRead(chats.get('a'), late)).toMatchObject({unread: 0, mentioned: false, readAt: at(5)});
    await wait(400);
    expect(send).toHaveBeenCalledWith('a');
  });
  it('shows what is really unread', () => {
    const old = chats.get('a');
    const newer = {id: 'a', unread: 1, readAt: at(0), last: {at: at(9)}} as any;
    expect(receipts.keepRead(old, newer)).toBe(newer);
    const elsewhere = {id: 'a', unread: 2, readAt: at(6), last: {at: at(9)}} as any;
    expect(receipts.keepRead(old, elsewhere)).toBe(elsewhere);
    expect(receipts.keepRead(undefined, newer)).toBe(newer);
  });
});
