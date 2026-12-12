import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {AppState} from 'react-native';
import {linkExpiring, linkExpiry} from '../src/messenger/links';

const mockRelay = jest.fn<(op: string, data?: any) => Promise<any>>();
jest.mock('../src/messenger/api', () => ({
  relay: (op: string, data?: any) => mockRelay(op, data),
  uploadFile: jest.fn(),
  cancelRemoteUpload: jest.fn(),
  withStatus: (message: string, status: number) =>
    Object.assign(new Error(message), {status}),
}));
import {createMessenger} from '../src/messenger/store';

const ME = 'sara@dm.sa';
const HOUR = 3_600_000;
// A link signed the way the panel does it (auth.ts signToken): base64url JSON, then the MAC.
function signed(id: string, expiresMs: number, version = 'a') {
  const body = Buffer.from(
    JSON.stringify({p: 'file', s: id, u: ME, e: Math.floor(expiresMs / 1000)}),
  ).toString('base64url');
  return `https://panel.example.com/api/messenger/v1/files/${id}?t=${body}.${version}`;
}
const group = {
  id: 'g1',
  kind: 'group',
  title: 'Sales',
  role: 'member',
  pinned: false,
  archived: false,
  unread: 0,
  memberCount: 3,
  createdAt: '2026-11-01T00:00:00.000Z',
};
const photo = (id: string, url: string, extra: object = {}) => ({
  id,
  conversationId: 'g1',
  sender: 'omar@dm.sa',
  kind: 'image',
  body: '',
  createdAt: '2026-11-05T10:00:00.000Z',
  reactions: [],
  file: {id: `f-${id}`, name: `${id}.jpg`, mime: 'image/jpeg', size: 9, url},
  ...extra,
});
const originalState = AppState.currentState;
let listed: any[] = [];
const asked: string[][] = [];
let relayKnowsLinks = true;
let relayKnowsPreviews = true;
function server() {
  mockRelay.mockImplementation(async (op, data) => {
    switch (op) {
      case 'bootstrap':
        return {me: {user: ME, name: 'Sara'}, limits: {}, conversations: [group], calls: []};
      case 'messages.list':
        return {messages: listed, more: false, newer: false, people: {}};
      case 'messages.pins':
        return {pins: []};
      case 'files.link': {
        if (!relayKnowsLinks)
          throw Object.assign(new Error('This messenger operation is not available'), {status: 403});
        asked.push(data.messageIds);
        const files: Record<string, any> = {};
        for (const id of data.messageIds)
          files[id] = {id: `f-${id}`, url: signed(id, Date.now() + 24 * HOUR, 'fresh'), expiresAt: new Date(Date.now() + 24 * HOUR).toISOString()};
        const links: Record<string, any> = {};
        for (const id of data.messageIds)
          links[id] = {url: `https://panel.example.com/img/${id}.fresh`, expiresAt: new Date(Date.now() + 24 * HOUR).toISOString()};
        return relayKnowsPreviews ? {files, links} : {files};
      }
      default:
        throw Object.assign(new Error('offline'), {status: 0});
    }
  });
}
const flush = async () => {
  for (let i = 0; i < 200; i++) await Promise.resolve();
};
async function open() {
  const m = createMessenger(ME, () => {});
  await m.start();
  await flush();
  await m.loadMessages('g1');
  await flush();
  return m;
}

beforeEach(async () => {
  (AppState as any).currentState = 'active';
  jest.useFakeTimers({doNotFake: ['nextTick', 'setImmediate']});
  await AsyncStorage.clear();
  listed = [];
  asked.length = 0;
  relayKnowsLinks = true;
  relayKnowsPreviews = true;
  mockRelay.mockReset();
  server();
});
afterEach(() => {
  (AppState as any).currentState = originalState;
  jest.useRealTimers();
});

describe('file link expiry', () => {
  it("reads the panel's expiresAt, or the expiry inside an older panel's link", () => {
    const at = Date.UTC(2026, 11, 5, 12);
    expect(linkExpiry({name: 'a', size: 1, url: 'x', expiresAt: new Date(at).toISOString()})).toBe(at);
    expect(linkExpiry({name: 'a', size: 1, url: signed('m1', at)})).toBe(at);
    expect(linkExpiry({name: 'a', size: 1, url: 'file:///data/photo.jpg'})).toBeNull();
    expect(linkExpiry({name: 'a', size: 1})).toBeNull();
    expect(linkExpiring({name: 'a', size: 1, url: signed('m1', at)}, at - HOUR)).toBe(true);
    expect(linkExpiring({name: 'a', size: 1, url: signed('m1', at)}, at - 3 * HOUR)).toBe(false);
  });
});

describe('fresh file links in an open chat', () => {
  it('asks only for links about to expire when a chat opens, and merges them in place', async () => {
    listed = [
      photo('m1', signed('m1', Date.now() + 30 * 60_000)),
      photo('m2', signed('m2', Date.now() + 20 * HOUR)),
      {...photo('m3', ''), file: null, kind: 'text', body: 'hi'},
    ];
    const m = await open();
    const before = m.thread('g1').list.map(x => x.id);
    m.setActive('g1');
    await flush();
    expect(asked).toEqual([['m1']]);
    const list = m.thread('g1').list;
    expect(list.map(x => x.id)).toEqual(before);
    expect(list[0].file?.url).toContain('.fresh');
    expect(list[0].file?.name).toBe('m1.jpg'); // the rest of the file stays
    expect(list[1].file?.url).not.toContain('.fresh');
    m.stop();
  });

  it('keeps refreshing while the chat stays open', async () => {
    listed = [photo('m1', signed('m1', Date.now() + 3 * HOUR))];
    const m = await open();
    m.setActive('g1');
    await flush();
    expect(asked).toEqual([]);
    jest.advanceTimersByTime(70 * 60_000); // 1 h 50 min left: refreshed by the timer
    await flush();
    expect(asked).toEqual([['m1']]);
    m.stop();
  });

  it('gives a failed photo a fresh link at once, and not again for 30 seconds', async () => {
    listed = [photo('m1', signed('m1', Date.now() + 20 * HOUR))];
    const m = await open();
    const shown = m.thread('g1').list[0];
    expect((await m.freshFile(shown)).url).toBe(shown.file!.url); // still good: no request
    expect(asked).toEqual([]);
    const file = await m.freshFile(shown, {force: true});
    expect(file.url).toContain('.fresh');
    expect(m.thread('g1').list[0].file?.url).toContain('.fresh');
    await m.freshFile(shown, {force: true});
    expect(asked).toEqual([['m1']]);
    m.stop();
  });

  it('falls back to the latest page when the ERP relay has no files.link yet', async () => {
    relayKnowsLinks = false;
    listed = [photo('m1', signed('m1', Date.now() + 10 * 60_000))];
    const m = await open();
    listed = [photo('m1', signed('m1', Date.now() + 20 * HOUR, 'listed'))];
    m.setActive('g1');
    await flush();
    expect(m.thread('g1').list[0].file?.url).toContain('.listed');
    m.stop();
  });
});

describe('link preview pictures', () => {
  const textWithPreview = (id: string, expiresMs: number) => ({
    ...photo(id, ''),
    file: null,
    kind: 'text',
    body: 'see https://example.com',
    link: {
      url: 'https://example.com',
      title: 'T',
      description: null,
      site: 'example.com',
      image: {url: `https://panel.example.com/img/${id}.old`, expiresAt: new Date(expiresMs).toISOString()},
    },
  });

  it('asks for a preview picture near expiry and replaces link.image', async () => {
    listed = [textWithPreview('p1', Date.now() + 30 * 60_000), textWithPreview('p2', Date.now() + 20 * HOUR)];
    const m = await open();
    m.setActive('g1');
    await flush();
    expect(asked).toEqual([['p1']]);
    const list = m.thread('g1').list;
    expect(list[0].link?.image?.url).toMatch(/p1\.fresh$/);
    expect(list[0].link?.title).toBe('T'); // the rest of the preview stays
    expect(list[1].link?.image?.url).toMatch(/p2\.old$/);
    m.stop();
  });

  it('leaves the picture alone when an older panel returns no links', async () => {
    relayKnowsPreviews = false;
    listed = [textWithPreview('p1', Date.now() + 30 * 60_000)];
    const m = await open();
    m.setActive('g1');
    await flush();
    expect(asked).toEqual([['p1']]);
    expect(m.thread('g1').list[0].link?.image?.url).toMatch(/p1\.old$/);
    m.stop();
  });
});
