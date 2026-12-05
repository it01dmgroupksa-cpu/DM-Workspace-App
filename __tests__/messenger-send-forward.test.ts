import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';

// Copies into the app's folder (keepFile) that finish only when the test says so.
const mockCopies: Record<string, () => void> = {};
jest.mock('react-native-blob-util', () => ({
  config: jest.fn(),
  fs: {
    dirs: {DocumentDir: '/tmp', DownloadDir: '/tmp'},
    isDir: () => Promise.resolve(true),
    mkdir: () => Promise.resolve(),
    unlink: () => Promise.resolve(),
    cp: (from: string) =>
      new Promise<void>(resolve => {
        mockCopies[from.split('/').pop()!] = resolve;
      }),
  },
}));
const mockRelay = jest.fn<(op: string, data?: any) => Promise<any>>();
jest.mock('../src/messenger/api', () => {
  const withStatus = (message: string, status: number) =>
    Object.assign(new Error(message), {status});
  return {
    relay: (op: string, data?: any) => mockRelay(op, data),
    uploadFile: jest.fn(),
    cancelRemoteUpload: jest.fn(),
    withStatus,
  };
});
import {uploadFile} from '../src/messenger/api';
import {createMessenger} from '../src/messenger/store';
import type {Message} from '../src/messenger/types';

const ME = 'sara@dm.sa';
const conv = {
  id: 'c1',
  kind: 'direct',
  title: '',
  peer: 'omar@dm.sa',
  role: 'member',
  pinned: false,
  archived: false,
  unread: 0,
  memberCount: 2,
  createdAt: '2026-11-01T00:00:00.000Z',
};
const offline = () =>
  Object.assign(new Error('No connection. Check your network.'), {status: 0});
const refused = () =>
  Object.assign(new Error('You are no longer a member of this group.'), {
    status: 403,
  });
const sent: any[] = [];
// Per chat: 'yes', 'no' (offline) or 'refuse'.
let accept: Record<string, 'yes' | 'no' | 'refuse'> = {};
async function serve(op: string, data?: any): Promise<any> {
  if (op === 'bootstrap')
    return {
      me: {user: ME, name: 'Sara'},
      limits: {},
      conversations: [
        conv,
        {...conv, id: 'c2', peer: 'mona@dm.sa'},
        {...conv, id: 'g1', kind: 'group', title: 'Site team', peer: null},
      ],
      calls: [],
    };
  if (op === 'messages.send') {
    const answer = accept[data.conversationId] || 'yes';
    if (answer === 'no') throw offline();
    if (answer === 'refuse') throw refused();
    let message = sent.find(m => m.clientId === data.clientId);
    if (!message) {
      message = {
        id: `m${sent.length + 1}`,
        clientId: data.clientId,
        conversationId: data.conversationId,
        sender: ME,
        kind: data.fileId ? 'image' : 'text',
        body: data.forwardOf ? 'the forwarded text' : data.body,
        forwarded: !!data.forwardOf,
        forwardOf: data.forwardOf,
        fileId: data.fileId,
        createdAt: new Date().toISOString(),
        reactions: [],
      };
      sent.push(message);
    }
    return {message};
  }
  throw offline(); // directory, stream.ticket, conversations.direct…
}
const flush = async () => {
  for (let i = 0; i < 200; i++) await Promise.resolve();
};
async function open() {
  const m = createMessenger(ME, () => {});
  await m.start();
  await flush();
  return m;
}
const mine = (m: ReturnType<typeof createMessenger>, chat: string) =>
  m.thread(chat).list.filter(x => x.sender === ME);
const upload = uploadFile as unknown as jest.Mock<(...args: any[]) => Promise<any>>;

beforeEach(async () => {
  jest.useFakeTimers({doNotFake: ['nextTick', 'setImmediate']});
  jest.spyOn(Math, 'random').mockReturnValue(1);
  await AsyncStorage.clear();
  sent.length = 0;
  accept = {};
  for (const k of Object.keys(mockCopies)) delete mockCopies[k];
  mockRelay.mockReset();
  mockRelay.mockImplementation(serve);
  upload.mockReset();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('photos sent together', () => {
  // Uploads that finish only when the test says so.
  let finish: Record<string, (fileId: string) => void>;
  beforeEach(() => {
    finish = {};
    upload.mockImplementation(
      (_c: any, f: any) =>
        new Promise(resolve => {
          finish[f.name] = id => resolve({id});
        }),
    );
  });
  const photo = (name: string) => ({
    uri: `file:///cache/${name}`,
    name,
    mime: 'image/jpeg',
    size: 3_000_000,
  });

  it('are posted in the order picked, even when later ones are copied and uploaded first', async () => {
    const m = await open();
    // As ChatScreen's sendFiles does: one call per file, none awaited.
    const done = ['a.jpg', 'b.jpg', 'c.jpg'].map(name => m.sendFile('c1', photo(name)));
    // Each holds its place at once, in the order picked.
    expect(mine(m, 'c1').map(x => x.upload?.name)).toEqual(['a.jpg', 'b.jpg', 'c.jpg']);
    await flush();
    expect(upload).not.toHaveBeenCalled(); // nothing uploads before its copy is kept
    mockCopies['c.jpg']();
    mockCopies['b.jpg']();
    await flush();
    expect(upload.mock.calls.map(c => (c[1] as any).name).sort()).toEqual(['b.jpg', 'c.jpg']);
    // The copy kept in the app's folder is what uploads.
    expect((upload.mock.calls[0][1] as any).uri).toContain('/messenger-outbox/');
    finish['c.jpg']('fc');
    finish['b.jpg']('fb');
    await flush();
    expect(sent).toEqual([]); // a.jpg goes first: b and c wait for it
    mockCopies['a.jpg']();
    await flush();
    finish['a.jpg']('fa');
    await Promise.all(done);
    await flush();
    expect(sent.map(x => x.fileId)).toEqual(['fa', 'fb', 'fc']);
    expect(m.pendingCount()).toBe(0);
    m.stop();
  });
});

describe('forwarding through the outgoing queue', () => {
  const source: Message = {
    id: 'src1',
    conversationId: 'c1',
    sender: 'omar@dm.sa',
    kind: 'text',
    body: 'the forwarded text',
    createdAt: '2026-12-01T09:00:00.000Z',
    reactions: [],
  };
  const photoMsg: Message = {
    ...source,
    id: 'src2',
    kind: 'image',
    body: 'site photo',
    file: {id: 'f9', name: 'site.jpg', size: 1000, mime: 'image/jpeg', url: 'https://x/f9'},
  };

  it('offline: shows as pending in each chat, with my note after it, and sends when back', async () => {
    const m = await open();
    accept = {c2: 'no', g1: 'no'};
    const {chats, failed} = await m.forward(
      [source, photoMsg],
      [{conversationId: 'c2'}, {conversationId: 'g1'}],
      'please check  ',
    );
    expect(chats).toBe(2);
    await flush();
    for (const chat of ['c2', 'g1']) {
      const list = mine(m, chat);
      expect(list.map(x => [x.kind, x.body, !!x.forwarded, !!x.pending])).toEqual([
        ['text', 'the forwarded text', true, true],
        ['image', 'site photo', true, true],
        ['text', 'please check', false, true],
      ]);
      expect(list[1].file?.url).toBe('https://x/f9'); // shows the photo while it waits
    }
    expect(m.pendingCount()).toBe(6);
    accept = {};
    await jest.advanceTimersByTimeAsync(60_000);
    await flush();
    const order = (chat: string) =>
      sent.filter(x => x.conversationId === chat).map(x => x.forwardOf || x.body);
    expect(order('c2')).toEqual(['src1', 'src2', 'please check']);
    expect(order('g1')).toEqual(['src1', 'src2', 'please check']);
    expect(m.pendingCount()).toBe(0);
    expect(await failed).toEqual([]);
    m.stop();
  });

  it('reports by name the chats that refused it in the end', async () => {
    const m = await open();
    accept = {g1: 'refuse'};
    const {failed} = await m.forward(
      [source],
      [{conversationId: 'c2'}, {conversationId: 'g1'}],
    );
    await flush();
    expect(await failed).toEqual(['Site team']);
    expect(sent.map(x => x.conversationId)).toEqual(['c2']);
    expect(mine(m, 'g1')[0]).toEqual(
      expect.objectContaining({failed: true, forwarded: true}),
    );
    m.stop();
  });

  it("names a new chat that couldn't be opened, and still forwards to the rest", async () => {
    const m = await open();
    const {chats, failed} = await m.forward(
      [source],
      [{user: 'ali.hassan@dm.sa'}, {user: 'mona@dm.sa'}],
    );
    expect(chats).toBe(1); // Mona's chat exists already: no network needed
    await flush();
    expect(await failed).toEqual(['Ali Hassan']);
    expect(sent.map(x => [x.conversationId, x.forwardOf])).toEqual([['c2', 'src1']]);
    m.stop();
  });
});
