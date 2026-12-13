import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';

// The relay is the only way out of the phone; each test decides how it answers.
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
// Signing out: the handlers Messenger registers are kept, so a test can sign out.
jest.mock('../src/messenger/session', () => {
  const actual = jest.requireActual('../src/messenger/session') as object;
  const handlers = new Set<any>();
  return {
    ...actual,
    onBeforeSignOut: (fn: any) => {
      handlers.add(fn);
      return () => {
        handlers.delete(fn);
      };
    },
    mockSignOutHandlers: handlers,
  };
});
import {cancelRemoteUpload, uploadFile} from '../src/messenger/api';
import {createMessenger} from '../src/messenger/store';
import RNBlobUtil from 'react-native-blob-util';
import {
  backoff,
  createChatCache,
  LARGE_STORE_BUDGET,
  loadSeq,
  saveDrafts,
  saveOutbox,
  saveSeq,
  SMALL_STORE_BUDGET,
  transient,
  utf8Bytes,
  wipe,
} from '../src/messenger/outbox';
import type {Conversation, Message} from '../src/messenger/types';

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
const sent: any[] = [];
let accept: 'no' | 'yes' | 'refuse' | 'lose-reply' = 'yes';
async function serve(op: string, data?: any): Promise<any> {
    if (op === 'bootstrap')
      return {
        me: {user: ME, name: 'Sara'},
        limits: {},
        conversations: [conv, {...conv, id: 'c2', peer: 'mona@dm.sa'}],
        calls: [],
      };
    if (op === 'messages.send') {
      if (accept === 'no') throw offline();
      if (accept === 'refuse')
        throw Object.assign(
          new Error('You are no longer a member of this group.'),
          {status: 417},
        );
      // The server keeps one message per clientId, as the panel does.
      let message = sent.find(m => m.clientId === data.clientId);
      if (!message) {
        message = {
          id: `m${sent.length + 1}`,
          clientId: data.clientId,
          conversationId: data.conversationId,
          sender: ME,
          kind: data.fileId ? 'image' : 'text',
          body: data.body,
          fileId: data.fileId,
          replyTo: data.replyTo,
          createdAt: new Date().toISOString(),
          reactions: [],
        };
        sent.push(message);
      }
      if (accept === 'lose-reply') {
        accept = 'yes';
        throw offline(); // stored, but the answer never came back
      }
      return {message};
    }
    throw offline(); // directory, stream.ticket…: not needed here
}
function server() {
  mockRelay.mockImplementation(serve);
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
const mine = (m: ReturnType<typeof createMessenger>) =>
  m.thread('c1').list.filter(x => x.sender === ME);

beforeEach(async () => {
  jest.useFakeTimers({doNotFake: ['nextTick', 'setImmediate']});
  jest.spyOn(Math, 'random').mockReturnValue(1);
  await AsyncStorage.clear();
  sent.length = 0;
  mockRelay.mockReset();
  server();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('the outgoing queue', () => {
  it('shows a message offline as pending, keeps it, and sends it by itself later', async () => {
    const m = await open();
    accept = 'no';
    await m.send('c1', 'hello');
    await flush();
    expect(mine(m)).toEqual([
      expect.objectContaining({body: 'hello', pending: true}),
    ]);
    expect(mine(m)[0].failed).toBeFalsy();
    expect(m.pendingCount()).toBe(1);
    const saved = JSON.parse(
      (await AsyncStorage.getItem(`messenger.${ME}.outbox`)) || '[]',
    );
    expect(saved).toEqual([
      expect.objectContaining({body: 'hello', state: 'queued'}),
    ]);

    accept = 'yes'; // the network is back
    await jest.advanceTimersByTimeAsync(backoff(1) + 10);
    await flush();
    expect(sent).toHaveLength(1);
    expect(mine(m)).toEqual([
      expect.objectContaining({id: 'm1', body: 'hello'}),
    ]);
    expect(mine(m)[0].pending).toBeFalsy();
    expect(m.pendingCount()).toBe(0);
    m.stop();
  });

  it('never duplicates a message whose reply was lost', async () => {
    const m = await open();
    accept = 'lose-reply';
    await m.send('c1', 'only once');
    await flush();
    await jest.advanceTimersByTimeAsync(backoff(1) + 10);
    await flush();
    expect(sent).toHaveLength(1);
    const calls = mockRelay.mock.calls.filter(([op]) => op === 'messages.send');
    expect(calls).toHaveLength(2);
    expect(calls[0][1].clientId).toBe(calls[1][1].clientId);
    expect(mine(m)).toHaveLength(1);
    m.stop();
  });

  it('sends in the order written', async () => {
    const m = await open();
    accept = 'no';
    for (const body of ['one', 'two', 'three']) await m.send('c1', body);
    await flush();
    accept = 'yes';
    // Each failed try waits longer, up to a minute.
    await jest.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(sent.map(x => x.body)).toEqual(['one', 'two', 'three']);
    m.stop();
  });

  it('marks a message failed only when the server refuses it, and retries on request', async () => {
    const m = await open();
    accept = 'refuse';
    await m.send('c1', 'refused');
    await flush();
    expect(mine(m)[0]).toMatchObject({
      failed: true,
      error: 'You are no longer a member of this group.',
    });
    accept = 'yes';
    await m.retryMessage(mine(m)[0]);
    await flush();
    expect(mine(m)).toEqual([
      expect.objectContaining({id: 'm1', body: 'refused'}),
    ]);
    m.stop();
  });

  it('keeps unsent messages and drafts across an app restart, then sends them', async () => {
    const first = await open();
    accept = 'no';
    await first.send('c1', 'written offline');
    first.setDraft('c1', 'half a thought');
    await flush();
    first.stop();
    await flush();

    const second = await open(); // the app opened again, still offline
    expect(mine(second)).toEqual([
      expect.objectContaining({body: 'written offline', pending: true}),
    ]);
    expect(second.draftOf('c1')).toBe('half a thought');
    accept = 'yes';
    await jest.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(sent.map(x => x.body)).toEqual(['written offline']);
    second.stop();
  });

  it('cancels a message that has not been sent', async () => {
    const m = await open();
    accept = 'no';
    await m.send('c1', 'never mind');
    await flush();
    m.discard(mine(m)[0]);
    accept = 'yes';
    await jest.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(sent).toHaveLength(0);
    expect(mine(m)).toHaveLength(0);
    m.stop();
  });
});

describe('uploads in the queue', () => {
  const file = {
    uri: 'file:///x/quote.pdf',
    name: 'quote.pdf',
    mime: 'application/pdf',
    size: 5_000_000,
  };
  const upload = uploadFile as unknown as jest.Mock<
    (...args: any[]) => Promise<any>
  >;
  beforeEach(() => {
    upload.mockReset();
    (cancelRemoteUpload as unknown as jest.Mock).mockReset();
  });

  it('a reply sent as a photo or file still quotes the message', async () => {
    const m = await open();
    await m.send('c1', 'which pipe?');
    await flush();
    const question = mine(m)[0];
    upload.mockResolvedValue({id: 'f1'});
    await m.sendFile('c1', {...file, name: 'pipe.jpg', mime: 'image/jpeg'}, false, question);
    await flush();
    const call = mockRelay.mock.calls.filter(([op]) => op === 'messages.send')[1][1];
    expect(call).toMatchObject({fileId: 'f1', replyTo: question.id});
    m.stop();
  });

  it('a reply to my own message that was still sending quotes it by its real id', async () => {
    const m = await open();
    accept = 'no';
    await m.send('c1', 'first');
    await flush();
    const pending = mine(m)[0];
    expect(pending.id.startsWith('local-')).toBe(true);
    await m.send('c1', 'about that', pending);
    await flush();
    accept = 'yes';
    await jest.advanceTimersByTimeAsync(60_000);
    await flush();
    const calls = mockRelay.mock.calls.filter(([op]) => op === 'messages.send').map(c => c[1]);
    const reply = calls.filter(c => c.body === 'about that').pop();
    expect(reply.replyTo).toBe('m1');
    m.stop();
  });

  it("frees the server's copy of an upload the server refused", async () => {
    const m = await open();
    upload.mockImplementation(async (_c, _f, _p, _t, resume) => {
      resume.onSession('up-9');
      throw Object.assign(
        new Error('Programs and web pages cannot be shared in chat.'),
        {status: 400},
      );
    });
    await m.sendFile('c1', file);
    await flush();
    expect(cancelRemoteUpload).toHaveBeenCalledWith('c1', 'up-9');
    expect(mine(m)[0]).toMatchObject({
      failed: true,
      error: 'Programs and web pages cannot be shared in chat.',
    });
    const saved = JSON.parse(
      (await AsyncStorage.getItem(`messenger.${ME}.outbox`)) || '[]',
    );
    expect(saved[0].uploadId).toBeUndefined();
    m.stop();
  });

  it('keeps the upload id when the network drops, and continues that upload after a restart', async () => {
    const first = await open();
    upload.mockImplementationOnce(async (_c, _f, _p, _t, resume) => {
      resume.onSession('up-7');
      throw Object.assign(new Error('Upload failed. Check your network.'), {
        status: 0,
      });
    });
    await first.sendFile('c1', file);
    await flush();
    const saved = JSON.parse(
      (await AsyncStorage.getItem(`messenger.${ME}.outbox`)) || '[]',
    );
    expect(saved[0]).toMatchObject({uploadId: 'up-7', state: 'queued'});
    expect(cancelRemoteUpload).not.toHaveBeenCalled(); // a dropped connection isn't a refusal
    first.stop();
    await flush();

    // The app is opened again: the same upload continues instead of starting over.
    upload.mockImplementation(async (_c, _f, _p, _t, resume) => {
      expect(resume.uploadId).toBe('up-7');
      return {id: 'file-1'};
    });
    const second = await open();
    await jest.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(upload).toHaveBeenCalledWith(
      'c1',
      expect.objectContaining({name: 'quote.pdf'}),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({uploadId: 'up-7'}),
    );
    second.stop();
  });

  it("cancelling a message stops its upload and frees the server's copy", async () => {
    const m = await open();
    let cancelled = false;
    upload.mockImplementation(
      (_c, _f, _p, onTask, resume) =>
        new Promise((_resolve, reject) => {
          resume.onSession('up-5');
          onTask(() => {
            cancelled = true;
            reject(Object.assign(new Error('Upload cancelled.'), {status: -1}));
          });
        }),
    );
    await m.sendFile('c1', file);
    await flush();
    m.discard(mine(m)[0]);
    await flush();
    expect(cancelled).toBe(true);
    expect(cancelRemoteUpload).toHaveBeenCalledWith('c1', 'up-5');
    expect(mine(m)).toHaveLength(0);
    m.stop();
  });
});

describe('what counts as worth retrying', () => {
  it('retries no network, timeouts, busy or restarting servers, not refusals', () => {
    expect(transient({status: 0})).toBe(true);
    expect(transient({status: 503})).toBe(true);
    expect(transient({status: 429})).toBe(true);
    expect(
      transient({
        status: 417,
        message:
          'Messenger is unavailable. Check your connection and try again.',
      }),
    ).toBe(true);
    expect(transient({status: 417, message: 'This message is too long.'})).toBe(
      false,
    );
    expect(
      transient({
        status: 403,
        message: 'This messenger operation is not available',
      }),
    ).toBe(false);
  });
  it('backs off exponentially up to a minute', () => {
    jest.spyOn(Math, 'random').mockReturnValue(1);
    expect(backoff(1)).toBe(2000);
    expect(backoff(3)).toBe(8000);
    expect(backoff(20)).toBe(60_000);
  });
});

describe('two lanes: an upload never holds back texts', () => {
  const upload = uploadFile as unknown as jest.Mock<
    (...args: any[]) => Promise<any>
  >;
  const photo = (name: string) => ({
    uri: `file:///x/${name}`,
    name,
    mime: 'image/jpeg',
    size: 90_000_000,
  });
  // Uploads that finish only when the test says so.
  let finish: Record<string, (fileId: string) => void>;
  beforeEach(() => {
    accept = 'yes';
    finish = {};
    upload.mockReset();
    upload.mockImplementation(
      (_c: any, f: any) =>
        new Promise(resolve => {
          finish[f.name] = id => resolve({id});
        }),
    );
  });
  const bodies = () => sent.map(x => x.fileId || x.body);

  it('sends texts in every chat while a big video uploads', async () => {
    const m = await open();
    await m.sendFile('c1', photo('video.mp4'));
    await m.send('c1', 'written after the video');
    await m.send('c2', 'another chat');
    await flush();
    expect(bodies()).toEqual(['written after the video', 'another chat']);
    finish['video.mp4']('f-video');
    await flush();
    expect(bodies()).toEqual(['written after the video', 'another chat', 'f-video']);
    expect(m.pendingCount()).toBe(0);
    m.stop();
  });

  it('uploads two files at a time', async () => {
    const m = await open();
    for (const name of ['a.jpg', 'b.jpg', 'c.jpg']) await m.sendFile('c1', photo(name));
    await flush();
    expect(upload).toHaveBeenCalledTimes(2);
    finish['a.jpg']('fa');
    await flush();
    expect(upload).toHaveBeenCalledTimes(3);
    m.stop();
  });

  it('keeps files in the order chosen, even when a later one finishes uploading first', async () => {
    const m = await open();
    await m.sendFile('c1', photo('big.jpg'));
    await m.sendFile('c1', photo('small.jpg'));
    await flush();
    finish['small.jpg']('f-small');
    await flush();
    expect(bodies()).toEqual([]);
    finish['big.jpg']('f-big');
    await flush();
    expect(bodies()).toEqual(['f-big', 'f-small']);
    m.stop();
  });

  it('a reply to a photo still uploading waits for it and quotes its real id; that chat keeps its order', async () => {
    const m = await open();
    await m.sendFile('c1', photo('pipe.jpg'));
    await flush();
    const pending = mine(m)[0];
    expect(pending.id.startsWith('local-')).toBe(true);
    await m.send('c1', 'this one', pending);
    await m.send('c1', 'and then');
    await m.send('c2', 'elsewhere');
    await flush();
    expect(bodies()).toEqual(['elsewhere']);
    finish['pipe.jpg']('f-pipe');
    await flush();
    expect(bodies()).toEqual(['elsewhere', 'f-pipe', 'this one', 'and then']);
    const photoId = sent.find(x => x.fileId === 'f-pipe').id;
    expect(sent.find(x => x.body === 'this one').replyTo).toBe(photoId);
    m.stop();
  });

  it("shows my photo after a text written later once the photo is sent, as everyone sees it", async () => {
    const m = await open();
    await m.sendFile('c1', photo('late.jpg'));
    jest.setSystemTime(Date.now() + 1000);
    await m.send('c1', 'written after');
    await flush();
    expect(mine(m).map(x => x.kind)).toEqual(['image', 'text']); // the photo is still pending
    jest.setSystemTime(Date.now() + 1000);
    finish['late.jpg']('f-late');
    await flush();
    expect(mine(m).map(x => x.kind)).toEqual(['text', 'image']);
    expect(mine(m).every(x => !x.pending)).toBe(true);
    m.stop();
  });

  it('a network failure in one chat holds back only that chat', async () => {
    const m = await open();
    mockRelay.mockImplementation(async (op, data) => {
      if (op === 'messages.send' && data.conversationId === 'c1') throw offline();
      return serve(op, data);
    });
    await m.send('c1', 'one');
    await m.send('c1', 'two');
    await m.send('c2', 'other chat');
    await flush();
    expect(bodies()).toEqual(['other chat']);
    server(); // c1 reachable again
    await jest.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(bodies()).toEqual(['other chat', 'one', 'two']);
    m.stop();
  });
});

describe('the chat cache on the phone, in chunks', () => {
  const P = `messenger.${ME}.`;
  const at = (n: number) => new Date(Date.UTC(2026, 10, 1) + n * 60_000).toISOString();
  const message = (chat: string, n: number, body = `message ${n}`): Message => ({
    id: `${chat}-m${n}`,
    conversationId: chat,
    sender: 'omar@dm.sa',
    kind: 'text',
    body,
    createdAt: at(n),
    reactions: [],
  });
  const range = (chat: string, from: number, to: number, body?: string) =>
    Array.from({length: to - from}, (_, i) => message(chat, from + i, body));
  // busiest first: the first chat's last message is the newest
  const convsOf = (ids: string[]) =>
    new Map<string, Conversation>(
      ids.map((id, i) => [
        id,
        {
          ...(conv as Conversation),
          id,
          last: {id: 'x', sender: 'omar@dm.sa', kind: 'text', at: at(100_000 - i)},
        },
      ]),
    );
  const save = (
    cache: ReturnType<typeof createChatCache>,
    threads: Record<string, Message[] | null>,
    convs = convsOf(Object.keys(threads)),
  ) =>
    cache.save({
      convs,
      threads: new Map(Object.entries(threads)),
      chats: true,
      people: () => [],
    });
  const read = async (record: string) => {
    const raw = await AsyncStorage.getItem(P + record);
    return raw === null ? null : JSON.parse(raw);
  };
  const ids = (list: Message[]) => list.map(m => m.id);
  let setItem: jest.SpiedFunction<typeof AsyncStorage.setItem>;
  // The chunk records of a chat written since the spy was last cleared.
  const chunksWritten = (chat: string) =>
    setItem.mock.calls
      .map(([key]) => String(key).slice(P.length))
      .filter(key => key.startsWith(`thread.${chat}.`))
      .sort();
  beforeEach(() => {
    setItem = jest.spyOn(AsyncStorage, 'setItem');
  });
  afterEach(() => {
    setItem.mockImplementation(async (key: string, value: string) => {
      await AsyncStorage.multiSet([[key, value]]);
    });
    // As setItem: the storage mock's own jest.fn keeps an implementation set on it.
    (AsyncStorage.removeItem as jest.Mock<any>).mockImplementation(async (key: any) => {
      await AsyncStorage.multiRemove([key]);
    });
  });

  it('a new message rewrites only the newest chunk', async () => {
    const cache = createChatCache(ME, Infinity);
    const list = range('c1', 0, 250);
    await save(cache, {c1: list});
    expect((await read('thread.c1')).chunks.map((c: any) => c.id)).toEqual(['0', '1', '2']);
    setItem.mockClear();
    await save(cache, {c1: [...list, message('c1', 250)]});
    expect(chunksWritten('c1')).toEqual(['thread.c1.2']);
    expect(ids(await read('thread.c1.2'))).toEqual(ids(range('c1', 200, 251)));
  });

  it('the 101st message starts a new chunk', async () => {
    const cache = createChatCache(ME, Infinity);
    const list = range('c1', 0, 100);
    await save(cache, {c1: list});
    expect((await read('thread.c1')).chunks).toHaveLength(1);
    setItem.mockClear();
    await save(cache, {c1: [...list, message('c1', 100)]});
    const {chunks} = await read('thread.c1');
    expect(chunks).toEqual([
      expect.objectContaining({id: '0', first: at(0), last: at(99)}),
      expect.objectContaining({id: '1', first: at(100), last: at(100)}),
    ]);
    expect(chunksWritten('c1')).toEqual(['thread.c1.1']);
    expect(ids(await read('thread.c1.1'))).toEqual(['c1-m100']);
  });

  it('over 1,000 messages drops the oldest chunk', async () => {
    const cache = createChatCache(ME, Infinity);
    const list = range('c1', 0, 1000);
    await save(cache, {c1: list});
    expect((await read('thread.c1')).chunks).toHaveLength(10);
    setItem.mockClear();
    await save(cache, {c1: [...list, message('c1', 1000)]});
    const {chunks} = await read('thread.c1');
    expect(chunks).toHaveLength(10);
    expect(chunks[0]).toMatchObject({id: '1', first: at(100)});
    expect(await read('thread.c1.0')).toBeNull();
    expect(chunksWritten('c1')).toEqual([`thread.c1.${chunks[9].id}`]); // only the new one
    let saved = 0;
    for (const c of chunks) saved += (await read(`thread.c1.${c.id}`)).length;
    expect(saved).toBe(901);
  });

  it('loads only the newest chunk at start; loadOlder returns the one before', async () => {
    await save(createChatCache(ME, Infinity), {c1: range('c1', 0, 250)});
    const cache = createChatCache(ME, Infinity);
    const loaded = await cache.load();
    expect(ids(loaded!.threads.get('c1')!)).toEqual(ids(range('c1', 200, 250)));
    expect(ids(await cache.loadOlder('c1', 'c1-m200', at(200)))).toEqual(
      ids(range('c1', 100, 200)),
    );
    expect(ids(await cache.loadOlder('c1', 'c1-m100'))).toEqual(ids(range('c1', 0, 100)));
    // A few before it in its chunk: those, and the chunk before.
    expect(ids(await cache.loadOlder('c1', 'c1-m210', at(210)))).toEqual(
      ids(range('c1', 100, 210)),
    );
    expect(await cache.loadOlder('c1', 'c1-m0', at(0))).toEqual([]);
    expect(await cache.loadOlder('c1', 'not-saved', at(5))).toEqual([]);
  });

  it('a legacy single-record thread still loads and is migrated', async () => {
    const legacy = range('c1', 0, 80);
    await AsyncStorage.setItem(
      P + 'chats',
      JSON.stringify({conversations: [{...conv, id: 'c1'}], people: [], threads: ['c1']}),
    );
    await AsyncStorage.setItem(P + 'thread.c1', JSON.stringify(legacy));
    const cache = createChatCache(ME, Infinity);
    const loaded = await cache.load();
    const list = loaded!.threads.get('c1')!;
    expect(ids(list)).toEqual(ids(legacy));
    // The next save writes it in chunks, even though nothing changed. Older versions didn't
    // keep it up to date while the chat was stale, so it stays marked: the chat's live list
    // replaces it.
    await save(cache, {c1: list}, convsOf(['c1']));
    expect(await read('thread.c1')).toEqual({
      chunks: [expect.objectContaining({id: '1', first: at(0), last: at(79)})],
      next: 2,
      replace: true,
    });
    expect(ids(await read('thread.c1.1'))).toEqual(ids(legacy));
    const again = await createChatCache(ME, Infinity).load();
    expect(ids(again!.threads.get('c1')!)).toEqual(ids(legacy));
  });

  it('a copy from before chunks is never kept as older history, also after the app stopped', async () => {
    const legacy = range('c1', 0, 80);
    legacy[10] = {...legacy[10], body: 'ORIGINAL TEXT later deleted for everyone'};
    await AsyncStorage.setItem(
      P + 'chats',
      JSON.stringify({conversations: [{...conv, id: 'c1'}], people: [], threads: ['c1']}),
    );
    await AsyncStorage.setItem(P + 'thread.c1', JSON.stringify(legacy));
    // Rewritten in chunks by a save that doesn't have the live list (the chat is stale), then
    // the app stops.
    const first = createChatCache(ME, Infinity);
    const loaded = await first.load();
    await save(first, {c1: null}, convsOf(['c1']));
    expect((await read('thread.c1')).replace).toBe(true);
    // Next start: the chat opens, and the panel's page (m30..m79) overlaps the saved copy.
    const cache = createChatCache(ME, Infinity);
    await cache.load();
    expect(loaded!.threads.has('c1')).toBe(true);
    await save(cache, {c1: range('c1', 30, 80)}, convsOf(['c1']));
    const {chunks, replace} = await read('thread.c1');
    expect(replace).toBeUndefined();
    expect(chunks).toHaveLength(1);
    expect(ids(await read(`thread.c1.${chunks[0].id}`))).toEqual(ids(range('c1', 30, 80)));
    expect(await cache.loadOlder('c1', 'c1-m30', at(30))).toEqual([]);
    const all: Message[] = [];
    for await (const part of cache.allMessages()) all.push(...part);
    expect(all.some(m => m.body.includes('ORIGINAL'))).toBe(false);
  });

  it('a chunk laid out anew takes an id never used in the chat, also after a restart', async () => {
    const cache = createChatCache(ME, Infinity);
    await save(cache, {c1: range('c1', 0, 250)}); // 0, 1, 2
    await save(cache, {c1: range('c1', 400, 410)}); // a gap: everything is replaced
    let manifest = await read('thread.c1');
    expect(manifest.chunks.map((c: any) => c.id)).toEqual(['3']);
    expect(manifest.next).toBe(4);
    for (const old of ['0', '1', '2']) expect(await read(`thread.c1.${old}`)).toBeNull();
    // The counter is on the phone: a later start doesn't take an old id again.
    const again = createChatCache(ME, Infinity);
    const loaded = await again.load();
    await save(again, {c1: [...loaded!.threads.get('c1')!]});
    await save(again, {c1: range('c1', 600, 605)});
    manifest = await read('thread.c1');
    expect(manifest.chunks.map((c: any) => c.id)).toEqual(['4']);
    expect(manifest.next).toBe(5);
    // A list that joins the saved messages keeps rewriting the same chunk.
    await save(again, {c1: range('c1', 600, 606)});
    expect((await read('thread.c1')).chunks.map((c: any) => c.id)).toEqual(['4']);
  });

  it('a reset is kept in the manifest until the live list replaces the saved copy', async () => {
    const cache = createChatCache(ME, Infinity);
    await save(cache, {c1: range('c1', 0, 250)});
    await cache.reset();
    await save(cache, {c1: null});
    expect((await read('thread.c1')).replace).toBe(true);
    // The app stopped; next start the panel's page overlaps the kept chunk, but replaces it.
    const again = createChatCache(ME, Infinity);
    await again.load();
    await save(again, {c1: range('c1', 230, 260)});
    const {chunks, replace} = await read('thread.c1');
    expect(replace).toBeUndefined();
    expect(chunks).toHaveLength(1);
    expect(ids(await read(`thread.c1.${chunks[0].id}`))).toEqual(ids(range('c1', 230, 260)));
  });

  it('a start whose reads fail cleans nothing up and removes no chunk', async () => {
    await save(createChatCache(ME, Infinity), {c1: range('c1', 0, 250), c2: range('c2', 0, 30)});
    const before = (await AsyncStorage.getAllKeys()).sort();
    const multiGet = jest.spyOn(AsyncStorage, 'multiGet');
    const real = async (keys: readonly string[]) =>
      keys.map(k => [k, (AsyncStorage as any).__INTERNAL_MOCK_STORAGE__[k] ?? null]) as any;
    // The chat list reads (getItem goes through multiGet here); the manifests can't be read.
    multiGet.mockImplementationOnce(real);
    multiGet.mockRejectedValueOnce(new Error('busy'));
    const first = createChatCache(ME, Infinity);
    expect((await first.load())!.threads.size).toBe(0);
    await first.drop('none'); // the queue is done (and cleanUp would have run)
    expect((await AsyncStorage.getAllKeys()).sort()).toEqual(before);
    // The manifests can, the newest chunks can't.
    multiGet.mockImplementationOnce(real);
    multiGet.mockImplementationOnce(real);
    multiGet.mockRejectedValueOnce(new Error('busy'));
    const second = createChatCache(ME, Infinity);
    expect((await second.load())!.threads.size).toBe(0);
    await second.drop('none');
    expect((await AsyncStorage.getAllKeys()).sort()).toEqual(before);
    // Readable again: everything is there.
    const third = await createChatCache(ME, Infinity).load();
    expect(ids(third!.threads.get('c1')!)).toEqual(ids(range('c1', 200, 250)));
  });

  it('unsave takes a message out of the chunk that holds it, and only that one', async () => {
    const cache = createChatCache(ME, Infinity);
    await save(cache, {c1: range('c1', 0, 250)});
    setItem.mockClear();
    await cache.unsave('c1', message('c1', 50));
    expect(chunksWritten('c1')).toEqual(['thread.c1.0']);
    expect(ids(await read('thread.c1.0'))).toEqual(ids(range('c1', 0, 100)).filter(id => id !== 'c1-m50'));
    expect(ids(await cache.loadOlder('c1', 'c1-m100', at(100)))).not.toContain('c1-m50');
    // Not on the phone: nothing is written.
    setItem.mockClear();
    await cache.unsave('c1', message('c1', 50));
    await cache.unsave('c9', message('c9', 1));
    expect(setItem).not.toHaveBeenCalled();
  });

  it('changes to saved chunks asked for together read and write each chunk once', async () => {
    const cache = createChatCache(ME, Infinity);
    await save(cache, {c1: range('c1', 0, 250)});
    setItem.mockClear();
    // A catch-up full of edits, reactions and deletions for older history.
    await Promise.all([
      cache.patch('c1', {...message('c1', 10), body: 'edited 10'}),
      cache.patch('c1', {...message('c1', 20), body: 'edited 20'}),
      cache.unsave('c1', message('c1', 30)),
      cache.patch('c1', {...message('c1', 10), body: 'edited again'}),
      cache.patch('c1', {...message('c1', 150), body: 'edited 150'}),
      cache.patch('c1', {...message('c1', 30), body: 'too late'}), // deleted for me first: stays out
      cache.patch('c9', {...message('c9', 1), body: 'not saved'}),
    ]);
    expect(chunksWritten('c1')).toEqual(['thread.c1.0', 'thread.c1.1']);
    expect(chunksWritten('c9')).toEqual([]);
    const first: Message[] = await read('thread.c1.0');
    expect(first.find(m => m.id === 'c1-m10')!.body).toBe('edited again');
    expect(first.find(m => m.id === 'c1-m20')!.body).toBe('edited 20');
    expect(ids(first)).toEqual(ids(range('c1', 0, 100)).filter(id => id !== 'c1-m30'));
    expect((await read('thread.c1.1')).find((m: Message) => m.id === 'c1-m150').body).toBe('edited 150');
  });

  it('a change asked for after a save is written after it, never folded in before it', async () => {
    const cache = createChatCache(ME, Infinity);
    await save(cache, {c1: range('c1', 0, 250)});
    const fresh = range('c1', 0, 250).map(m => (m.id === 'c1-m20' ? {...m, body: 'from the panel'} : m));
    await Promise.all([
      cache.patch('c1', {...message('c1', 10), body: 'edited 10'}),
      save(cache, {c1: fresh}),
      cache.patch('c1', {...message('c1', 20), body: 'edited after'}),
    ]);
    const first: Message[] = await read('thread.c1.0');
    expect(first.find(m => m.id === 'c1-m20')!.body).toBe('edited after');
  });

  it('searching the phone reads saved chunks several at a time, newest first, each once', async () => {
    await save(createChatCache(ME, Infinity), {c1: range('c1', 0, 1000), c2: range('c2', 0, 150)});
    const cache = createChatCache(ME, Infinity);
    await cache.load(); // holds only each chat's newest chunk
    const multiGet = jest.spyOn(AsyncStorage, 'multiGet');
    multiGet.mockClear();
    const parts: Message[][] = [];
    for await (const part of cache.allMessages()) parts.push(part);
    expect(parts.map(p => p[0].id)).toEqual([
      ...[9, 8, 7, 6, 5, 4, 3, 2, 1, 0].map(i => `c1-m${i * 100}`),
      'c2-m100',
      'c2-m0',
    ]);
    // 10 chunks not held, read in 2 trips instead of 10.
    expect(multiGet.mock.calls.length).toBeLessThanOrEqual(2);
    // A search given up stops reading.
    multiGet.mockClear();
    let stop = false;
    for await (const part of cache.allMessages(undefined, () => stop)) {
      expect(part.length).toBeGreaterThan(0);
      stop = true;
    }
    expect(multiGet).not.toHaveBeenCalled(); // the newest chunk is held; nothing more is read
  });

  it('unsave of a chunk\'s last message: the manifest goes first, then the chunk', async () => {
    const cache = createChatCache(ME, Infinity);
    await save(cache, {c1: range('c1', 0, 101)}); // chunk 1 holds only m100
    const removeItem = AsyncStorage.removeItem as jest.Mock<any>;
    const order: string[] = [];
    setItem.mockImplementation(async (key: string, value: string) => {
      order.push(key.slice(P.length));
      await AsyncStorage.multiSet([[key, value]]);
    });
    removeItem.mockImplementation(async (key: any) => {
      order.push('-' + String(key).slice(P.length));
      await AsyncStorage.multiRemove([key]);
    });
    await cache.unsave('c1', message('c1', 100));
    expect(order).toEqual(['thread.c1', '-thread.c1.1']);
    expect((await read('thread.c1')).chunks.map((c: any) => c.id)).toEqual(['0']);
    // The only message of the chat: its manifest and chunk go.
    await save(cache, {c2: range('c2', 0, 1)});
    await cache.unsave('c2', message('c2', 0));
    expect((await AsyncStorage.getAllKeys()).filter(k => k.startsWith(P + 'thread.c2'))).toEqual([]);
  });

  it('a chat cleared elsewhere: its saved copy goes only when it holds messages from then or before', async () => {
    const cache = createChatCache(ME, Infinity);
    await save(cache, {c1: range('c1', 0, 250)});
    expect(await cache.clearTo('c1', at(-5))).toBe(false); // cleared before anything saved
    expect(await read('thread.c1')).not.toBeNull();
    expect(await cache.clearTo('c1', at(120))).toBe(true);
    expect((await AsyncStorage.getAllKeys()).filter(k => k.startsWith(P + 'thread.c1'))).toEqual([]);
    expect(await cache.clearTo('c9', at(120))).toBe(false);
  });

  it('closed (signing out): it waits for the save running, and nothing more is written', async () => {
    const cache = createChatCache(ME, Infinity);
    // Slow writes: the save is still writing when the phone signs out.
    const tick = () => new Promise(resolve => setImmediate(resolve));
    setItem.mockImplementation(async (key: string, value: string) => {
      await tick();
      await AsyncStorage.multiSet([[key, value]]);
    });
    setItem.mockClear();
    const running = save(cache, {c1: range('c1', 0, 250)});
    while (!setItem.mock.calls.length) await tick();
    const queued = save(cache, {c1: range('c1', 0, 251)}); // asked for, not started
    await cache.close();
    expect(await read('chats')).not.toBeNull(); // the running save finished first
    expect(ids(await read('thread.c1.2'))).toEqual(ids(range('c1', 200, 250)));
    await AsyncStorage.clear(); // the wipe
    await Promise.all([running, queued]);
    await save(cache, {c1: range('c1', 0, 252)});
    await cache.patch('c1', {...message('c1', 5), body: 'edited'});
    await cache.unsave('c1', message('c1', 6));
    await cache.reset();
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
    expect(await cache.loadOlder('c1', 'c1-m200', at(200))).toEqual([]);
  });

  // The bytes the chat cache takes in the store (UTF-8, as SQLite keeps it).
  const stored = async () => {
    let total = 0;
    for (const key of await AsyncStorage.getAllKeys())
      if (key.startsWith(P + 'chats') || key.startsWith(P + 'thread.'))
        total += Buffer.byteLength((await AsyncStorage.getItem(key))!, 'utf8');
    return total;
  };

  it('small store: stays under its budget and the outbox still saves', async () => {
    // The store as Android builds before 4 have it: one 6 MB SQLite file for the whole app, where
    // a write past the cap fails. About 2 MB of it is other app data already.
    const CAP = 6 * 1024 * 1024;
    const storage = (AsyncStorage as any).__INTERNAL_MOCK_STORAGE__ as Record<string, string>;
    const bytes = (key: string, value?: string) =>
      value == null ? 0 : Buffer.byteLength(key, 'utf8') + Buffer.byteLength(value, 'utf8');
    const used = () => Object.entries(storage).reduce((n, [k, v]) => n + bytes(k, v), 0);
    setItem.mockImplementation(async (key: string, value: string) => {
      if (used() - bytes(key, storage[key]) + bytes(key, value) > CAP)
        throw new Error('database or disk is full');
      await AsyncStorage.multiSet([[key, value]]);
    });
    await AsyncStorage.multiSet([['app.other', 'y'.repeat(2_000_000)]]);
    // The mock enforces the cap.
    await expect(AsyncStorage.setItem('app.huge', 'z'.repeat(4_500_000))).rejects.toThrow('full');

    const cache = createChatCache(ME, SMALL_STORE_BUDGET);
    const chats: Record<string, Message[]> = {};
    const big = 'x'.repeat(1000);
    for (let i = 0; i < 60; i++) chats[`c${i}`] = range(`c${i}`, 0, 300, big);
    await save(cache, chats); // c0 is the busiest, c59 the quietest
    expect(await stored()).toBeLessThanOrEqual(SMALL_STORE_BUDGET);
    expect(await stored()).toBeGreaterThan(SMALL_STORE_BUDGET * 0.8);
    // The busiest chat keeps its newest messages; the quietest went first.
    const busiest = await read('thread.c0');
    expect(ids(await read(`thread.c0.${busiest.chunks.at(-1).id}`))).toEqual(
      ids(range('c0', 200, 300)),
    );
    expect(await read('thread.c59')).toBeNull();
    expect((await read('chats')).threads[0]).toBe('c0');

    // More messages keep it under the budget, and the outgoing queue and drafts still save.
    await save(cache, {...chats, c0: [...chats.c0, message('c0', 300, big)]});
    expect(await stored()).toBeLessThanOrEqual(SMALL_STORE_BUDGET);
    expect(used()).toBeLessThanOrEqual(CAP);
    const item = {
      clientId: 'q1',
      conversationId: 'c0',
      createdAt: at(400),
      body: 'still saved '.repeat(2000),
      state: 'queued' as const,
      attempts: 0,
    };
    expect(await saveOutbox(ME, [item])).toBe(true);
    expect(await read('outbox')).toEqual([item]);
    expect(await saveDrafts(ME, new Map([['c0', 'a draft '.repeat(2000)]]))).toBe(true);
    expect(await read('drafts')).toEqual({c0: 'a draft '.repeat(2000)});
  });

  it('the budget counts bytes: Arabic and emoji take more than a byte a character', async () => {
    const mixed = 'مرحبا بكم 😀 hello ';
    expect(utf8Bytes(mixed)).toBe(Buffer.byteLength(mixed, 'utf8'));
    expect(utf8Bytes('\ud83d')).toBe(3); // half a pair on its own
    const cache = createChatCache(ME, SMALL_STORE_BUDGET);
    const chats: Record<string, Message[]> = {};
    const arabic = 'السلام عليكم ورحمة الله 🌙✨ '.repeat(30);
    for (let i = 0; i < 40; i++) chats[`c${i}`] = range(`c${i}`, 0, 300, arabic);
    await save(cache, chats);
    let characters = 0;
    for (const key of await AsyncStorage.getAllKeys())
      if (key.startsWith(P + 'chats') || key.startsWith(P + 'thread.'))
        characters += (await AsyncStorage.getItem(key))!.length;
    const bytes = await stored();
    expect(bytes).toBeLessThanOrEqual(SMALL_STORE_BUDGET);
    expect(bytes).toBeGreaterThan(SMALL_STORE_BUDGET * 0.8);
    expect(characters).toBeLessThan(bytes * 0.7); // counting characters would overfill it
    await saveOutbox(ME, []);
    expect(await read('outbox')).toEqual([]);
  });

  it('the budget: 3.5 MB on Android before build 4, 30 MB after, counts only on iPhone', () => {
    const budgetOn = (os: string, build4: boolean) => {
      let budget = 0;
      jest.isolateModules(() => {
        jest.doMock('../src/messenger/nativeCalls', () => ({androidBuild4: build4}));
        const {Platform: isolated} = require('react-native');
        Object.defineProperty(isolated, 'OS', {value: os, configurable: true});
        budget = require('../src/messenger/outbox').storeBudget();
      });
      jest.dontMock('../src/messenger/nativeCalls');
      return budget;
    };
    expect(budgetOn('android', false)).toBe(3_500_000);
    expect(SMALL_STORE_BUDGET).toBe(3_500_000);
    expect(budgetOn('android', true)).toBe(30_000_000);
    expect(LARGE_STORE_BUDGET).toBe(30_000_000);
    expect(budgetOn('ios', true)).toBe(Infinity);
  });

  it('Android build 4 and later: the 30 MB budget trims as the small one does', async () => {
    // 30 MB of messages: 40 chats x 1,000 messages of ~1 KB.
    const cache = createChatCache(ME, LARGE_STORE_BUDGET);
    const chats: Record<string, Message[]> = {};
    const big = 'y'.repeat(900);
    for (let i = 0; i < 40; i++) chats[`c${i}`] = range(`c${i}`, 0, 1000, big);
    await save(cache, chats);
    const bytes = await stored();
    expect(bytes).toBeLessThanOrEqual(LARGE_STORE_BUDGET);
    expect(bytes).toBeGreaterThan(LARGE_STORE_BUDGET * 0.9);
    const busiest = await read('thread.c0');
    expect(busiest.chunks).toHaveLength(10); // the busiest keep all their history
    // The quietest lost their older chunks first.
    expect((await read('thread.c39')).chunks).toHaveLength(1);
  });

  // setItem that holds writes to some keys until released, noting the order writes land in.
  // (The storage mock's setItem is itself a jest.fn: writes go through multiSet, and the
  // block puts a plain pass-through back after each test.)
  function slowWrites(held: (key: string) => boolean) {
    const landed: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => (release = resolve));
    setItem.mockImplementation(async (key: string, value: string) => {
      if (held(key)) await gate;
      landed.push(key.slice(P.length));
      await AsyncStorage.multiSet([[key, value]]);
    });
    return {landed, release};
  }

  it('the change number is written after the chat writes it covers', async () => {
    const cache = createChatCache(ME, Infinity);
    const list = range('c1', 0, 150);
    await save(cache, {c1: list});
    const {landed, release} = slowWrites(key => key.includes('thread.c1.'));
    const saving = cache.save({
      convs: convsOf(['c1']),
      threads: new Map([['c1', [...list, message('c1', 150)]]]),
      chats: true,
      people: () => [],
      seq: 7,
      writeSeq: true,
    });
    await flush();
    expect(landed).not.toContain('seq'); // the chunk is still being written
    release();
    await saving;
    expect(landed.indexOf('seq')).toBeGreaterThan(landed.indexOf('thread.c1.1'));
    expect(landed.at(-1)).toBe('seq');
    expect(await read('seq')).toBe(7);
    expect((await read('chats')).upTo).toEqual({c1: 7});
  });

  it("a patch's chunk write lands before the change number that covers it", async () => {
    const cache = createChatCache(ME, Infinity);
    await save(cache, {c1: range('c1', 0, 250)});
    const {landed, release} = slowWrites(key => key.endsWith('thread.c1.0'));
    const patching = cache.patch('c1', {...message('c1', 50), body: 'edited'});
    const saving = cache.save({
      convs: convsOf(['c1']),
      threads: new Map([['c1', null]]),
      chats: true,
      people: () => [],
      seq: 9,
      writeSeq: true,
    });
    await flush();
    expect(landed).not.toContain('seq');
    release();
    await Promise.all([patching, saving]);
    expect(landed.indexOf('thread.c1.0')).toBeGreaterThanOrEqual(0);
    expect(landed.indexOf('seq')).toBeGreaterThan(landed.indexOf('thread.c1.0'));
    expect((await read('thread.c1.0'))[50].body).toBe('edited');
  });

  // A save of c1's list with the change number, as store.tsx asks for it.
  const saveAt = (
    cache: ReturnType<typeof createChatCache>,
    list: Message[],
    seq: number,
    writeSeq = true,
  ) =>
    cache.save({
      convs: convsOf(['c1']),
      threads: new Map([['c1', list]]),
      chats: true,
      people: () => [],
      seq,
      writeSeq,
    });
  // Fails writes to the keys chosen while `on` is true (a full store).
  function failingWrites(fails: (key: string) => boolean) {
    const state = {on: true};
    setItem.mockImplementation(async (key: string, value: string) => {
      if (state.on && fails(key)) throw new Error('database or disk is full');
      await AsyncStorage.multiSet([[key, value]]);
    });
    return state;
  }

  // Every record of a chat on the phone (its manifest and chunks).
  const recordsOf = async (chat: string) =>
    (await AsyncStorage.getAllKeys()).filter(k => k.startsWith(`${P}thread.${chat}`));
  // Fails removals of the keys chosen while `on` is true.
  function failingRemovals(fails: (key: string) => boolean) {
    const state = {on: true};
    jest.spyOn(AsyncStorage, 'removeItem').mockImplementation(async (key: string) => {
      if (state.on && fails(key)) throw new Error('database or disk is full');
      await AsyncStorage.multiRemove([key]);
    });
    return state;
  }

  it("a chunk that can't be written: the chat leaves the phone, and no change number that save", async () => {
    const cache = createChatCache(ME, Infinity);
    const list = range('c1', 0, 150);
    await saveAt(cache, list, 5);
    const failing = failingWrites(key => key.endsWith('thread.c1.1'));
    const next = [...list, message('c1', 150)];
    await saveAt(cache, next, 7);
    expect(await read('seq')).toBe(5);
    expect(await recordsOf('c1')).toEqual([]); // manifest and chunks gone: it loads from the panel
    expect((await read('chats')).threads).toEqual([]);
    expect((await read('chats')).upTo).toEqual({});
    // The next save with its list writes it anew, whole, and the change number.
    failing.on = false;
    await saveAt(cache, next, 7, false);
    expect((await read('thread.c1')).chunks.map((c: any) => c.id)).toEqual(['0', '1']);
    expect(ids(await read('thread.c1.1'))).toEqual(ids(range('c1', 100, 151)));
    expect((await read('chats')).upTo).toEqual({c1: 7});
    expect(await read('seq')).toBe(7);
  });

  it("an edit whose chunk can't be written is never served stale, even when the chat isn't saved again", async () => {
    const cache = createChatCache(ME, Infinity);
    const list = range('c1', 0, 250);
    await saveAt(cache, list, 5);
    failingWrites(key => key.endsWith('thread.c1.1'));
    const edited = list.map(m =>
      m.id === 'c1-m120' ? {...m, body: 'edited', editedAt: at(300)} : m,
    );
    await saveAt(cache, edited, 7);
    expect(await read('seq')).toBe(5);
    // The chat goes stale (or shows older history): store.tsx passes null; the number moves on.
    await cache.save({
      convs: convsOf(['c1']),
      threads: new Map([['c1', null]]),
      chats: false,
      people: () => [],
      seq: 7,
      writeSeq: false,
    });
    expect(await read('seq')).toBe(7);
    // Next start: nothing of c1 on the phone, so scrolling back asks the panel.
    const again = createChatCache(ME, Infinity);
    const loaded = await again.load();
    expect(loaded!.threads.has('c1')).toBe(false);
    expect(await again.loadOlder('c1', 'c1-m200', at(200))).toEqual([]);
    for (const key of await AsyncStorage.getAllKeys())
      expect(await AsyncStorage.getItem(key)).not.toContain('message 120');
  });

  it("a chat that can't be removed either holds the change number back until it is", async () => {
    const cache = createChatCache(ME, Infinity);
    const list = range('c1', 0, 150);
    await saveAt(cache, list, 5);
    failingWrites(key => key.endsWith('thread.c1.1'));
    const removals = failingRemovals(key => key.includes('thread.c1'));
    await saveAt(cache, [...list, message('c1', 150)], 7);
    expect(await read('seq')).toBe(5);
    const stale = {
      convs: convsOf(['c1']),
      threads: new Map<string, Message[] | null>([['c1', null]]),
      chats: false,
      people: () => [],
    };
    await cache.save({...stale, seq: 8, writeSeq: true}); // a save that works otherwise
    await cache.save({...stale, seq: 8, writeSeq: false});
    expect(await read('seq')).toBe(5);
    expect((await recordsOf('c1')).length).toBeGreaterThan(0);
    removals.on = false;
    await cache.save({...stale, seq: 9, writeSeq: true}); // removal tried again: done
    expect(await recordsOf('c1')).toEqual([]);
    expect(await read('seq')).toBe(9);
  });

  it('an unsettled chat written anew, whole, releases the change number', async () => {
    const cache = createChatCache(ME, Infinity);
    const list = range('c1', 0, 150);
    await saveAt(cache, list, 5);
    const writes = failingWrites(key => key.endsWith('thread.c1.1'));
    failingRemovals(key => key.endsWith('thread.c1.0'));
    const next = [...list, message('c1', 150)];
    await saveAt(cache, next, 7);
    expect(await read('seq')).toBe(5);
    writes.on = false;
    await saveAt(cache, next, 8); // its whole layout, written anew (over chunk 0 too)
    expect((await read('thread.c1')).chunks.map((c: any) => c.id)).toEqual(['0', '1']);
    expect(ids(await read('thread.c1.0'))).toEqual(ids(range('c1', 0, 100)));
    expect(await read('seq')).toBe(8);
  });

  it('a chat that is cleared leaves the unsettled ones', async () => {
    const cache = createChatCache(ME, Infinity);
    const list = range('c1', 0, 150);
    await saveAt(cache, list, 5);
    failingWrites(key => key.endsWith('thread.c1.1'));
    failingRemovals(key => key.endsWith('thread.c1'));
    await saveAt(cache, [...list, message('c1', 150)], 7);
    await cache.drop('c1');
    await cache.save({
      convs: convsOf(['c1']),
      threads: new Map([['c1', null]]),
      chats: false,
      people: () => [],
      seq: 8,
      writeSeq: true,
    });
    expect(await read('seq')).toBe(8);
  });

  it("the chat list that can't be written: no change number, and the next save writes both", async () => {
    const cache = createChatCache(ME, Infinity);
    const list = range('c1', 0, 50);
    await saveAt(cache, list, 5);
    const failing = failingWrites(key => key.endsWith('.chats'));
    await saveAt(cache, [...list, message('c1', 50)], 7);
    expect(await read('seq')).toBe(5);
    expect((await read('chats')).upTo).toEqual({c1: 5});
    failing.on = false;
    await cache.save({
      convs: convsOf(['c1']),
      threads: new Map([['c1', [...list, message('c1', 50)]]]),
      chats: false, // nothing new for the list: written again all the same
      people: () => [],
      seq: 7,
      writeSeq: false,
    });
    expect((await read('chats')).upTo).toEqual({c1: 7});
    expect(await read('seq')).toBe(7);
  });

  // iPhone line: no box.ts (the native SecureBox came with a newer build). outbox.ts stores
  // text as it is and its seal can't fail, so this path can't happen here.
  it.skip('a save stopped by a seal that fails: the chats it was laying out leave the phone', async () => {
    const box = require('../src/messenger/box');
    const original = box.seal;
    const cache = createChatCache(ME, Infinity);
    const list = range('c1', 0, 150);
    await saveAt(cache, list, 5);
    let refuse = true;
    jest.spyOn(box, 'seal').mockImplementation(async (text: any) => {
      if (refuse && String(text).includes('c1-m150')) throw new Error('Keystore refused');
      return original(text);
    });
    const next = [...list, message('c1', 150)];
    await expect(saveAt(cache, next, 7)).resolves.toBeUndefined(); // never rejects
    expect(await read('seq')).toBe(5);
    expect(await recordsOf('c1')).toEqual([]);
    refuse = false;
    await saveAt(cache, next, 7, false);
    expect((await read('thread.c1')).chunks.map((c: any) => c.id)).toEqual(['0', '1']);
    expect(ids(await read('thread.c1.1'))).toEqual(ids(range('c1', 100, 151)));
    expect((await read('chats')).upTo).toEqual({c1: 7});
    expect(await read('seq')).toBe(7);
  });

  it("a patch that can't be written: the chat leaves the phone", async () => {
    const cache = createChatCache(ME, Infinity);
    await saveAt(cache, range('c1', 0, 250), 5);
    failingWrites(key => key.endsWith('thread.c1.1'));
    await cache.patch('c1', {...message('c1', 150), body: 'edited'});
    expect(await recordsOf('c1')).toEqual([]); // never its old text after the number moves
    await cache.save({
      convs: convsOf(['c1']),
      threads: new Map([['c1', null]]),
      chats: true,
      people: () => [],
      seq: 9,
      writeSeq: true,
    });
    expect(await recordsOf('c1')).toEqual([]);
    expect((await read('chats')).threads).toEqual([]);
    expect(await read('seq')).toBe(9);
  });

  it('a copy from before chunks has no stamp, whatever the chat list says', async () => {
    await AsyncStorage.setItem(
      P + 'chats',
      JSON.stringify({
        conversations: [{...conv, id: 'c1'}, {...conv, id: 'c2'}],
        people: [],
        threads: ['c1', 'c2'],
        upTo: {c1: 50, c2: 50},
      }),
    );
    await AsyncStorage.setItem(P + 'thread.c1', JSON.stringify(range('c1', 0, 80)));
    await AsyncStorage.setItem(
      P + 'thread.c2',
      JSON.stringify({chunks: [{id: '0', first: at(0), last: at(9)}]}),
    );
    await AsyncStorage.setItem(P + 'thread.c2.0', JSON.stringify(range('c2', 0, 10)));
    const loaded = await createChatCache(ME, Infinity).load();
    expect(loaded!.upTo.has('c1')).toBe(false);
    expect(loaded!.upTo.get('c2')).toBe(50);
  });

  it('a list that reaches into the newest chunk keeps the older chunks', async () => {
    const cache = createChatCache(ME, Infinity);
    await save(cache, {c1: range('c1', 0, 250)});
    setItem.mockClear();
    // Only the latest 30 in memory (a fresh page from the server), and a new one.
    await save(cache, {c1: [...range('c1', 220, 250), message('c1', 250)]});
    const {chunks} = await read('thread.c1');
    expect(chunks.map((c: any) => c.id)).toEqual(['0', '1', '2']);
    expect(ids(await read('thread.c1.0'))).toEqual(ids(range('c1', 0, 100)));
    expect(ids(await read('thread.c1.2'))).toEqual(ids(range('c1', 200, 251)));
    expect(chunksWritten('c1')).toEqual(['thread.c1.2']);
  });

  it("a list that doesn't reach the saved messages replaces them all", async () => {
    const cache = createChatCache(ME, Infinity);
    await save(cache, {c1: range('c1', 0, 250)});
    await save(cache, {c1: range('c1', 400, 410)});
    const {chunks} = await read('thread.c1');
    expect(chunks).toHaveLength(1);
    expect(ids(await read(`thread.c1.${chunks[0].id}`))).toEqual(ids(range('c1', 400, 410)));
    const left = (await AsyncStorage.getAllKeys()).filter(k => k.startsWith(P + 'thread.c1.'));
    expect(left).toEqual([`${P}thread.c1.${chunks[0].id}`]);
  });

  it('patch rewrites only the chunk that holds the message', async () => {
    const cache = createChatCache(ME, Infinity);
    await save(cache, {c1: range('c1', 0, 250)});
    setItem.mockClear();
    await cache.patch('c1', {...message('c1', 50), body: 'edited', editedAt: at(500)});
    expect(chunksWritten('c1')).toEqual(['thread.c1.0']);
    expect((await read('thread.c1.0'))[50]).toMatchObject({body: 'edited', editedAt: at(500)});
    // Deleted for everyone: it stays, as its deleted form.
    setItem.mockClear();
    await cache.patch('c1', {...message('c1', 120), deleted: true, body: '', file: null});
    expect(chunksWritten('c1')).toEqual(['thread.c1.1']);
    expect((await read('thread.c1.1'))[20]).toMatchObject({id: 'c1-m120', deleted: true, body: ''});
    // Not on the phone: nothing is written.
    setItem.mockClear();
    await cache.patch('c1', {...message('c1', 50), id: 'elsewhere'});
    await cache.patch('c9', message('c9', 1));
    expect(setItem).not.toHaveBeenCalled();
  });

  it('a reset keeps only what the panel gives next; a chat that is gone leaves the phone', async () => {
    const cache = createChatCache(ME, Infinity);
    await save(cache, {c1: range('c1', 0, 250), c2: range('c2', 0, 150)});
    await cache.reset();
    expect(await read('thread.c1.0')).toBeNull();
    expect(await read('thread.c1.1')).toBeNull();
    expect(await read('thread.c2.0')).toBeNull();
    // The panel's page reaches into the newest chunk, but only it is kept.
    await save(cache, {c1: range('c1', 240, 251), c2: null}, convsOf(['c1']));
    const {chunks} = await read('thread.c1');
    expect(chunks).toHaveLength(1);
    expect(ids(await read(`thread.c1.${chunks[0].id}`))).toEqual(ids(range('c1', 240, 251)));
    // c2 is no longer in the chat list: everything saved for it goes.
    expect((await AsyncStorage.getAllKeys()).filter(k => k.startsWith(P + 'thread.c2'))).toEqual(
      [],
    );
    expect((await read('chats')).threads).toEqual(['c1']);
  });

  it('clearing a chat drops what was saved for it', async () => {
    const cache = createChatCache(ME, Infinity);
    await save(cache, {c1: range('c1', 0, 150)});
    await cache.drop('c1');
    expect((await AsyncStorage.getAllKeys()).filter(k => k.startsWith(P + 'thread.c1'))).toEqual(
      [],
    );
  });

  it('signing out removes every chunk', async () => {
    (RNBlobUtil.fs as any).unlink = jest.fn(async () => {});
    await save(createChatCache(ME, Infinity), {c1: range('c1', 0, 250)});
    await saveOutbox(ME, []);
    await wipe(ME);
    expect((await AsyncStorage.getAllKeys()).filter(k => k.startsWith(P))).toEqual([]);
  });

  it('a chunk that cannot be read is skipped, and the next save repairs the manifest', async () => {
    await save(createChatCache(ME, Infinity), {c1: range('c1', 0, 250), c2: range('c2', 0, 150)});
    await AsyncStorage.setItem(P + 'thread.c1.1', 'not json{');
    await AsyncStorage.setItem(P + 'thread.c2.1', 'not json{'); // c2's newest
    const cache = createChatCache(ME, Infinity);
    const loaded = await cache.load();
    expect(ids(loaded!.threads.get('c1')!)).toEqual(ids(range('c1', 200, 250)));
    expect(loaded!.threads.has('c2')).toBe(false); // loads from the server
    // Scrolling back meets the broken chunk: nothing older from the phone (the server is asked).
    expect(await cache.loadOlder('c1', 'c1-m200', at(200))).toEqual([]);
    await save(cache, {c1: loaded!.threads.get('c1')!, c2: null});
    expect((await read('thread.c1')).chunks.map((c: any) => c.id)).toEqual(['2']);
    expect(await read('thread.c1.0')).toBeNull();
    expect(await read('thread.c1.1')).toBeNull();
    expect((await read('thread.c2')).chunks.map((c: any) => c.id)).toEqual(['0']);
    expect(ids(await read('thread.c2.0'))).toEqual(ids(range('c2', 0, 100)));
  });

  it('allMessages reads every saved chunk, one at a time', async () => {
    await save(createChatCache(ME, Infinity), {c1: range('c1', 0, 250), c2: range('c2', 0, 30)});
    const cache = createChatCache(ME, Infinity);
    await cache.load();
    const seen: number[] = [];
    for await (const chunk of cache.allMessages()) seen.push(chunk.length);
    expect(seen).toEqual([50, 100, 100, 30]);
  });

  it('allMessages stops reading chunks once the search is stale', async () => {
    await save(createChatCache(ME, Infinity), {c1: range('c1', 0, 250), c2: range('c2', 0, 30)});
    const cache = createChatCache(ME, Infinity);
    await cache.load();
    // The storage mock's own jest.fn: counted, not replaced.
    const reads = AsyncStorage.getItem as jest.Mock<any>;
    reads.mockClear();
    let stale = false;
    const seen: number[] = [];
    for await (const chunk of cache.allMessages(undefined, () => stale)) {
      seen.push(chunk.length);
      stale = true;
    }
    // The newest chunk of the busiest chat was held in memory; one more may be read, no more.
    expect(seen.length).toBeLessThanOrEqual(1);
    expect(reads.mock.calls.length).toBeLessThanOrEqual(1);
    // One chat only.
    const only: number[] = [];
    for await (const chunk of cache.allMessages('c2')) only.push(chunk.length);
    expect(only).toEqual([30]);
  });

  it('around gives the chunk with a message and its neighbours, oldest first', async () => {
    await save(createChatCache(ME, Infinity), {c1: range('c1', 0, 250)});
    const cache = createChatCache(ME, Infinity);
    await cache.load();
    // Chunks: 0..99, 100..199, 200..249. The middle one has both neighbours.
    expect(ids(await cache.around('c1', 'c1-m150', at(150)))).toEqual(ids(range('c1', 0, 250)));
    expect(ids(await cache.around('c1', 'c1-m150'))).toEqual(ids(range('c1', 0, 250)));
    expect(ids(await cache.around('c1', 'c1-m10', at(10)))).toEqual(ids(range('c1', 0, 200)));
    expect(ids(await cache.around('c1', 'c1-m220', at(220)))).toEqual(ids(range('c1', 100, 250)));
    expect(await cache.around('c1', 'c1-nope')).toEqual([]);
    expect(await cache.around('zzz', 'c1-m60')).toEqual([]);
  });

  it('around shows a message once when two chunks it read both hold it (a save laid them out meanwhile)', async () => {
    await AsyncStorage.setItem(
      P + 'chats',
      JSON.stringify({conversations: [{...conv, id: 'c1'}], people: [], threads: ['c1']}),
    );
    await AsyncStorage.setItem(
      P + 'thread.c1',
      JSON.stringify({
        chunks: [
          {id: '0', first: at(0), last: at(99)},
          {id: '1', first: at(90), last: at(150)},
        ],
      }),
    );
    await AsyncStorage.setItem(P + 'thread.c1.0', JSON.stringify(range('c1', 0, 100)));
    await AsyncStorage.setItem(P + 'thread.c1.1', JSON.stringify(range('c1', 90, 151)));
    const cache = createChatCache(ME, Infinity);
    await cache.load();
    expect(ids(await cache.around('c1', 'c1-m50', at(50)))).toEqual(ids(range('c1', 0, 151)));
  });

  it('around with the time reads only the chunk that holds it and its neighbours', async () => {
    await save(createChatCache(ME, Infinity), {c1: range('c1', 0, 250)});
    const cache = createChatCache(ME, Infinity);
    await cache.load(); // the newest chunk (200..249) is held
    const reads = AsyncStorage.getItem as jest.Mock<any>;
    const chunkReads = () => reads.mock.calls.filter(([k]) => String(k).includes('thread.c1.')).length;
    reads.mockClear();
    // m10 is in the oldest chunk: that one and the next, none else.
    await cache.around('c1', 'c1-m10', at(10));
    expect(chunkReads()).toBe(2);
    // Not on the phone, but its time is in the middle chunk: that chunk only (no neighbours).
    reads.mockClear();
    expect(await cache.around('c1', 'c1-nope', at(150))).toEqual([]);
    expect(chunkReads()).toBe(1);
    // A time the phone has no chunk for: nothing is read.
    reads.mockClear();
    expect(await cache.around('c1', 'c1-old', at(-5))).toEqual([]);
    expect(chunkReads()).toBe(0);
  });

  it('a save does not wait for around', async () => {
    await save(createChatCache(ME, Infinity), {c1: range('c1', 0, 250)});
    const cache = createChatCache(ME, Infinity);
    await cache.load();
    const reads = AsyncStorage.getItem as jest.Mock<any>;
    const real = reads.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>(done => (release = done));
    reads.mockImplementation((async (key: string) => {
      if (String(key).includes('thread.c1.')) await gate;
      return real(key);
    }) as any);
    try {
      const searching = cache.around('c1', 'c1-m10', at(10));
      let saved = false;
      const writing = save(cache, {c2: range('c2', 0, 3)}).then(() => (saved = true));
      for (let i = 0; i < 300; i++) await Promise.resolve();
      expect(saved).toBe(true);
      release();
      await Promise.all([searching, writing]);
    } finally {
      reads.mockImplementation(real);
    }
  });
});

describe('the Messenger and its saved history', () => {
  const P = `messenger.${ME}.`;
  const at = (n: number) => new Date(Date.UTC(2026, 10, 1) + n * 60_000).toISOString();
  const message = (n: number): Message => ({
    id: `m-${n}`,
    conversationId: 'c1',
    sender: 'omar@dm.sa',
    kind: 'text',
    body: `message ${n}`,
    createdAt: at(n),
    reactions: [],
  });
  const range = (from: number, to: number) =>
    Array.from({length: to - from}, (_, i) => message(from + i));
  const chatList = (): Conversation[] => [
    {...(conv as Conversation), last: {id: 'm-249', sender: 'omar@dm.sa', kind: 'text', at: at(249)}},
    {...(conv as Conversation), id: 'c2', peer: 'mona@dm.sa'},
  ];
  // The test server, with some operations answered differently.
  function answering(extra: (op: string, data: any) => any) {
    mockRelay.mockImplementation(async (op, data) => {
      const answer = await extra(op, data);
      return answer !== undefined ? answer : serve(op, data);
    });
  }
  const read = async (record: string) => {
    const raw = await AsyncStorage.getItem(P + record);
    return raw === null ? null : JSON.parse(raw);
  };
  const ids = (list: Message[]) => list.map(x => x.id);
  // A current panel: change numbers, and changes.since (nothing new by default).
  beforeEach(() =>
    answering(async (op, data) => {
      if (op === 'bootstrap') return {...(await serve(op, data)), seq: 5};
      if (op === 'changes.since') return {changes: [], last: data.after, more: false, reset: false};
      return undefined;
    }),
  );
  // c1's last 250 messages on the phone, and the change number they were saved at.
  async function savedHistory() {
    const convs = new Map<string, Conversation>(chatList().map(c => [c.id, c]));
    await createChatCache(ME, Infinity).save({
      convs,
      threads: new Map([['c1', range(0, 250)]]),
      chats: true,
      people: () => [],
      seq: 5,
      writeSeq: true,
    });
  }

  it('scrolling back reads the phone first, then the server', async () => {
    await savedHistory();
    const m = await open();
    expect(m.thread('c1').list).toHaveLength(50);
    const listed = () => mockRelay.mock.calls.filter(([op]) => op === 'messages.list');
    expect(await m.loadMessages('c1', 'older')).toBe(true);
    expect(m.thread('c1').list.map(x => x.id)).toEqual(range(100, 250).map(x => x.id));
    await m.loadMessages('c1', 'older');
    expect(m.thread('c1').list).toHaveLength(250);
    expect(listed()).toHaveLength(0);
    // Nothing older on the phone: the server is asked, from the oldest one shown.
    await m.loadMessages('c1', 'older');
    expect(listed()).toHaveLength(1);
    expect(listed()[0][1].before).toMatchObject({id: 'm-0'});
    m.stop();
  });

  it('opening a message that is only on the phone shows the phone’s window, also offline, never saved as live', async () => {
    await savedHistory();
    const m = await open();
    answering(op => {
      if (op === 'messages.list') throw Object.assign(new Error('No connection.'), {status: 0});
      return undefined;
    });
    const before = await read('thread.c1');
    expect(await m.loadMessages('c1', {around: 'm-20'})).toBe(true);
    const th = m.thread('c1');
    expect(th.list.some(x => x.id === 'm-20')).toBe(true);
    expect(th.newer).toBe(true);
    expect(th.list[0].id).toBe('m-0');
    // Not the live list: nothing is written for it.
    await jest.advanceTimersByTimeAsync(3000);
    await flush();
    expect(await read('thread.c1')).toEqual(before);
    // A message the phone doesn't have, offline: nothing opens.
    expect(await m.loadMessages('c1', {around: 'm-9999'})).toBe(false);
    m.stop();
  });

  describe('opening a message by id', () => {
    const chunkReads = () =>
      (AsyncStorage.getItem as jest.Mock<any>).mock.calls.filter(([k]) =>
        String(k).includes('thread.c1.'),
      ).length;
    const listed = () => mockRelay.mock.calls.filter(([op]) => op === 'messages.list');
    const around = (m: any) => (op: string, data: any) =>
      op === 'messages.list' && data.around
        ? {messages: range(10, 40), more: false, newer: true}
        : undefined;

    it('online without its time goes straight to the panel and reads no saved chunk', async () => {
      await savedHistory();
      const m = await open();
      (m.state as any).connection = 'online';
      answering(around(m));
      (AsyncStorage.getItem as jest.Mock<any>).mockClear();
      expect(await m.loadMessages('c1', {around: 'm-20'})).toBe(true);
      expect(chunkReads()).toBe(0);
      expect(listed()).toHaveLength(1);
      expect(listed()[0][1].around).toBe('m-20');
      m.stop();
    });

    it('offline without its time uses the phone', async () => {
      await savedHistory();
      const m = await open();
      (m.state as any).connection = 'offline';
      answering(op => {
        if (op === 'messages.list') throw Object.assign(new Error('No connection.'), {status: 0});
        return undefined;
      });
      expect(await m.loadMessages('c1', {around: 'm-20'})).toBe(true);
      expect(m.thread('c1').list.some(x => x.id === 'm-20')).toBe(true);
      m.stop();
    });

    it('with its time, online, reads the phone’s chunks around it, then asks the panel, and keeps "more"', async () => {
      await savedHistory();
      const m = await open();
      (m.state as any).connection = 'online';
      answering(around(m));
      (AsyncStorage.getItem as jest.Mock<any>).mockClear();
      expect(await m.loadMessages('c1', {around: 'm-120', at: at(120)})).toBe(true);
      expect(chunkReads()).toBeLessThanOrEqual(3);
      expect(listed()).toHaveLength(1);
      const th = m.thread('c1');
      expect(th.list.some(x => x.id === 'm-120')).toBe(true);
      expect(th.newer).toBe(true);
      // The panel said nothing older, but the phone holds older chunks: scrolling back goes on.
      expect(th.more).toBe(true);
      // A message the phone doesn't have: at most the chunks around its time, then the panel.
      (AsyncStorage.getItem as jest.Mock<any>).mockClear();
      expect(await m.loadMessages('c1', {around: 'm-9999', at: at(120)})).toBe(true);
      expect(chunkReads()).toBeLessThanOrEqual(3);
      expect(listed()).toHaveLength(2);
      m.stop();
    });
  });

  it("a change to a message not in memory is written to the phone's copy, not shown out of place", async () => {
    await savedHistory();
    const m = await open();
    m.receive({...message(10), body: 'edited', editedAt: at(600)});
    await flush();
    expect(m.thread('c1').list.some(x => x.id === 'm-10')).toBe(false);
    expect(JSON.parse((await AsyncStorage.getItem(P + 'thread.c1.0'))!)[10]).toMatchObject({
      body: 'edited',
    });
    m.stop();
  });

  it('a stale chat is never saved with a gap, and scrolling back past one asks the panel', async () => {
    await savedHistory();
    // The catch-up at start can't reach the panel: the saved copy shows, stale.
    answering(async (op, data) => {
      if (op === 'bootstrap') return {...(await serve(op, data)), seq: 5};
      if (op === 'changes.since') throw offline();
      return undefined;
    });
    const m = await open();
    expect(m.thread('c1').stale).toBe(true);
    // A new message for c1, not open, long after the saved ones: memory holds a gap.
    m.receive(message(400));
    await jest.advanceTimersByTimeAsync(3000);
    await flush();
    const manifest = await read('thread.c1');
    expect(manifest.chunks.map((c: any) => c.id)).toEqual(['0', '1', '2']);
    expect(ids(await read('thread.c1.2'))).toEqual(ids(range(200, 250)));
    expect((await read('chats')).upTo.c1).toBe(5); // not raised: the list isn't being saved

    // c1 is opened: the panel's latest page (351..400) doesn't reach the saved messages.
    answering((op, data) =>
      op !== 'messages.list'
        ? undefined
        : data.before
        ? {messages: range(301, 351), more: true}
        : {messages: range(351, 401), more: true},
    );
    await m.loadMessages('c1');
    await jest.advanceTimersByTimeAsync(3000);
    await flush();
    const reloaded = await read('thread.c1');
    expect(reloaded.chunks).toHaveLength(1);
    expect(ids(await read(`thread.c1.${reloaded.chunks[0].id}`))).toEqual(ids(range(351, 401)));
    // Scrolling back: the phone has nothing before m-351 any more; the panel is asked.
    mockRelay.mockClear();
    await m.loadMessages('c1', 'older');
    const listed = mockRelay.mock.calls.filter(([op]) => op === 'messages.list');
    expect(listed).toHaveLength(1);
    expect(listed[0][1].before).toMatchObject({id: 'm-351'});
    expect(m.thread('c1').list[0].id).toBe('m-301');
    m.stop();
  });

  it('a cold start applies the changes since the saved number, to saved history too', async () => {
    await savedHistory();
    await saveSeq(ME, 10);
    answering(async (op, data) => {
      if (op === 'bootstrap') return {...(await serve(op, data)), seq: 20};
      if (op === 'changes.since')
        return data.after === 10
          ? {
              changes: [
                {type: 'message', message: {...message(10), body: 'edited', editedAt: at(600)}, seq: 11},
                {type: 'message', message: {...message(120), deleted: true, body: ''}, seq: 12},
              ],
              last: 12,
              more: false,
              reset: false,
            }
          : {changes: [], last: data.after, more: false, reset: false};
      return undefined;
    });
    const m = await open();
    await flush();
    expect(mockRelay.mock.calls.filter(([op]) => op === 'changes.since')[0][1]).toEqual({after: 10});
    // Older history on the phone (not in memory) has the edit and the deletion.
    expect((await read('thread.c1.0'))[10]).toMatchObject({body: 'edited', editedAt: at(600)});
    expect((await read('thread.c1.1'))[20]).toMatchObject({id: 'm-120', deleted: true});
    expect(m.thread('c1').list.some(x => x.id === 'm-10')).toBe(false);
    // Only then does the panel's number from the start count.
    expect(m.lastSeq()).toBe(20);
    await jest.advanceTimersByTimeAsync(3000);
    await flush();
    expect(await loadSeq(ME)).toBe(20);
    m.stop();
  });

  describe('a chat saved before chunks (one record, by an older version)', () => {
    const ORIGINAL = 'ORIGINAL TEXT later deleted for everyone';
    async function legacyHistory(seq?: number) {
      const legacy = range(0, 80);
      legacy[10] = {...legacy[10], body: ORIGINAL};
      await AsyncStorage.setItem(
        P + 'chats',
        JSON.stringify({conversations: chatList(), people: [], threads: ['c1']}),
      );
      await AsyncStorage.setItem(P + 'thread.c1', JSON.stringify(legacy));
      if (seq) await saveSeq(ME, seq);
    }
    // The panel: change numbers, changes.since as asked, and c1's latest page m-30..m-79,
    // which overlaps the saved copy.
    function panel(reset: boolean) {
      answering(async (op, data) => {
        if (op === 'bootstrap') return {...(await serve(op, data)), seq: 5};
        if (op === 'changes.since')
          return reset
            ? {changes: [], last: 0, more: false, reset: true}
            : {changes: [], last: data.after, more: false, reset: false};
        if (op === 'conversations.list') return {conversations: chatList(), seq: 5};
        if (op === 'messages.list')
          return data.before ? {messages: [], more: false} : {messages: range(30, 80), more: true};
        return undefined;
      });
    }
    // Started, the first save done (the old record rewritten in chunks), c1 opened and saved:
    // nothing older than the panel's page is on the phone, and scrolling back asks the panel.
    async function opened() {
      const m = await open();
      await jest.advanceTimersByTimeAsync(3000);
      await flush();
      await m.loadMessages('c1');
      await jest.advanceTimersByTimeAsync(3000);
      await flush();
      const cache = createChatCache(ME, Infinity);
      await cache.load();
      expect(await cache.loadOlder('c1', 'm-30', at(30))).toEqual([]);
      const all: Message[] = [];
      for await (const part of cache.allMessages()) all.push(...part);
      expect(ids(all).sort()).toEqual(ids(range(30, 80)).sort());
      expect(await m.searchSaved('ORIGINAL')).toEqual([]);
      mockRelay.mockClear();
      await m.loadMessages('c1', 'older');
      const listed = mockRelay.mock.calls.filter(([op]) => op === 'messages.list');
      expect(listed).toHaveLength(1);
      expect(listed[0][1].before).toMatchObject({id: 'm-30'});
      expect(m.thread('c1').list.some(x => x.body === ORIGINAL)).toBe(false);
      m.stop();
    }

    it('without a saved number', async () => {
      await legacyHistory();
      panel(false);
      await opened();
    });

    it('with a saved number the panel resets', async () => {
      await legacyHistory(3);
      panel(true);
      await opened();
    });

    it('with a saved number and every change since applied', async () => {
      await legacyHistory(3);
      panel(false);
      await opened();
    });

    it('rewritten in chunks, then the app stopped before the chat was opened', async () => {
      await legacyHistory(3);
      panel(false);
      const first = await open();
      await jest.advanceTimersByTimeAsync(3000);
      await flush();
      first.stop();
      expect((await read('thread.c1')).replace).toBe(true);
      await opened();
    });
  });

  it('deleted for me: it leaves the saved copy, scrolling back and search', async () => {
    await savedHistory();
    const m = await open();
    answering(op => (op === 'messages.delete' ? {} : undefined));
    await m.remove(message(10), false);
    await flush();
    expect(ids(await read('thread.c1.0'))).not.toContain('m-10');
    expect(ids(await read('thread.c1.0'))).toHaveLength(99);
    expect(ids(await m.searchSaved('message 10'))).not.toContain('m-10');
    // Hidden on this phone but still in a saved copy it couldn't change: search leaves it out.
    await m.remove({...message(20), createdAt: at(9999)}, false);
    await flush();
    expect(ids(await read('thread.c1.0'))).toContain('m-20');
    expect(ids(await m.searchSaved('message 20'))).not.toContain('m-20');
    expect(ids(await m.searchSaved('message 21'))).toContain('m-21');
    m.stop();
  });

  it('messages deleted for me on another device leave the screen and what the phone saved', async () => {
    await savedHistory();
    // m-120 is only in an older saved chunk; m-249 is on screen too.
    const hidden = [message(120), message(249)].map(x => ({id: x.id, createdAt: x.createdAt}));
    answering(async (op, data) => {
      if (op === 'bootstrap') return {...(await serve(op, data)), seq: 5};
      if (op === 'changes.since')
        return data.after === 5
          ? {
              changes: hidden.map((h, i) => ({type: 'conversation', conversationId: 'c1', hidden: h, seq: 6 + i})),
              last: 7,
              more: false,
              reset: false,
            }
          : {changes: [], last: data.after, more: false, reset: false};
      if (op === 'conversations.get') return {conversation: chatList()[0]};
      return undefined;
    });
    const m = await open();
    await jest.advanceTimersByTimeAsync(3000);
    await flush();
    expect(m.thread('c1').list.some(x => x.id === 'm-249')).toBe(false);
    expect(m.thread('c1').list.some(x => x.id === 'm-248')).toBe(true);
    expect(await m.searchSaved('message 120')).toEqual([]);
    const {chunks} = await read('thread.c1');
    const saved = (await Promise.all(chunks.map((c: any) => read(`thread.c1.${c.id}`)))).flat();
    expect(saved.map((x: Message) => x.id)).not.toContain('m-120');
    expect(saved.map((x: Message) => x.id)).not.toContain('m-249');
    expect(saved).toHaveLength(248);
    // Scrolling back doesn't find it either.
    await m.loadMessages('c1', 'older');
    await m.loadMessages('c1', 'older');
    expect(m.thread('c1').list.some(x => x.id === 'm-120')).toBe(false);
    expect(m.lastSeq()).toBe(7);
    m.stop();
  });

  describe('a chat cleared on another device', () => {
    // page: what the panel's latest page of c1 holds after that clear.
    const cleared = (clearedAt: string, page: Message[] = []) =>
      answering(async (op, data) => {
        if (op === 'bootstrap') return {...(await serve(op, data)), seq: 5};
        if (op === 'changes.since')
          return data.after === 5
            ? {changes: [{type: 'conversation', conversationId: 'c1', seq: 6}], last: 6, more: false, reset: false}
            : {changes: [], last: data.after, more: false, reset: false};
        if (op === 'conversations.get')
          return {conversation: {...chatList()[0], clearedAt}};
        if (op === 'messages.list') return {messages: page, more: page.length > 0};
        return undefined;
      });
    const kept = async () =>
      (await AsyncStorage.getAllKeys()).filter(k => k.startsWith(P + 'thread.c1'));

    it('its row (a conversation change) drops what the phone saved up to the clear', async () => {
      await savedHistory();
      // Cleared after m-240: the panel's latest page (m-241..m-249) overlaps the saved copy.
      cleared(at(240), range(241, 250));
      const m = await open();
      await jest.advanceTimersByTimeAsync(3000);
      await flush();
      expect(m.convs.get('c1')!.clearedAt).toBe(at(240));
      expect(await kept()).toEqual([]);
      expect(m.thread('c1').list.some(x => x.id === 'm-240')).toBe(false);
      expect(await m.searchSaved('message 120')).toEqual([]);
      // Opened: only what the panel gives.
      await m.loadMessages('c1');
      await jest.advanceTimersByTimeAsync(3000);
      await flush();
      const {chunks} = await read('thread.c1');
      expect(chunks).toHaveLength(1);
      expect(ids(await read(`thread.c1.${chunks[0].id}`))).toEqual(ids(range(241, 250)));
      m.stop();
    });

    it('a clear older than everything saved drops nothing', async () => {
      await savedHistory();
      cleared(at(-100), range(200, 250));
      const m = await open();
      await jest.advanceTimersByTimeAsync(3000);
      await flush();
      expect(await kept()).toHaveLength(4); // the manifest and 3 chunks
      expect(m.thread('c1').list.length).toBeGreaterThan(0);
      m.stop();
    });

    it('the open chat loads again', async () => {
      await savedHistory();
      answering(async (op, data) => {
        if (op === 'bootstrap') return {...(await serve(op, data)), seq: 5};
        if (op === 'changes.since') return {changes: [], last: data.after, more: false, reset: false};
        if (op === 'messages.list') return {messages: range(200, 250), more: true};
        if (op === 'conversations.get')
          return {conversation: {...chatList()[0], clearedAt: at(240)}};
        return undefined;
      });
      const m = await open();
      m.setActive('c1');
      await m.loadMessages('c1');
      answering(async op => {
        if (op === 'messages.list') return {messages: range(241, 250), more: false};
        if (op === 'conversations.get')
          return {conversation: {...chatList()[0], clearedAt: at(240)}};
        return undefined;
      });
      await m.fetchConversation('c1');
      await flush();
      expect(ids(m.thread('c1').list)).toEqual(ids(range(241, 250)));
      await jest.advanceTimersByTimeAsync(3000);
      await flush();
      const {chunks} = await read('thread.c1');
      expect(chunks).toHaveLength(1);
      expect(ids(await read(`thread.c1.${chunks[0].id}`))).toEqual(ids(range(241, 250)));
      m.stop();
    });
  });

  it('signing out while a save waits or runs leaves nothing of this employee on the phone', async () => {
    (RNBlobUtil.fs as any).unlink = jest.fn(async () => {});
    await savedHistory();
    const m = await open();
    m.receive(message(250));
    await jest.advanceTimersByTimeAsync(2500); // a save starts
    m.receive(message(251)); // and the next one waits
    const {mockSignOutHandlers} = require('../src/messenger/session');
    await Promise.all([...mockSignOutHandlers].map((fn: any) => fn(true)));
    m.receive(message(252)); // still open until the screen goes
    await jest.advanceTimersByTimeAsync(5000);
    await flush();
    m.stop();
    await flush();
    expect((await AsyncStorage.getAllKeys()).filter(k => k.startsWith(P))).toEqual([]);
  });

  it('a send, a draft or a copied file finishing after the sign-out wipe writes nothing back', async () => {
    const fs = RNBlobUtil.fs as any;
    fs.unlink = jest.fn(async () => {});
    fs.isDir = jest.fn(async () => true);
    fs.cp = jest.fn(async () => {});
    let answer: (v: any) => void = () => {};
    answering(async (op, data) => {
      if (op === 'messages.send')
        return new Promise(resolve => {
          answer = () => resolve(serve(op, data));
        });
      return serve(op, data);
    });
    const m = await open();
    await m.send('c1', 'on its way'); // queued, and the send is out
    await flush();
    saveOutbox(ME, [{clientId: 'x', conversationId: 'c1'} as any]); // a write already running
    const {mockSignOutHandlers} = require('../src/messenger/session');
    await Promise.all([...mockSignOutHandlers].map((fn: any) => fn(true)));
    answer(null); // the send comes back: the queue would be saved again
    m.setDraft('c1', 'typed after'); // the screen is still up
    const file = m.sendFile('c1', {uri: 'file:///tmp/a.jpg', name: 'a.jpg', mime: 'image/jpeg', size: 10});
    await file.catch(() => {});
    await jest.advanceTimersByTimeAsync(5000);
    await flush();
    m.stop();
    await flush();
    expect((await AsyncStorage.getAllKeys()).filter(k => k.startsWith(P))).toEqual([]);
    // The copy made for the queue after the wipe is removed again.
    const copied = fs.cp.mock.calls.map(([, to]: any) => to);
    expect(copied).toHaveLength(1);
    expect(fs.unlink.mock.calls.map(([p]: any) => p)).toContain(copied[0]);
  });

  it('a cold start whose saved number is too old resets the saved history', async () => {
    await savedHistory();
    await saveSeq(ME, 10);
    answering(async (op, data) => {
      if (op === 'bootstrap') return {...(await serve(op, data)), seq: 20};
      if (op === 'changes.since') return {changes: [], last: 0, more: false, reset: true};
      if (op === 'conversations.list') return {conversations: chatList(), seq: 30};
      return undefined;
    });
    const m = await open();
    await flush();
    expect(mockRelay.mock.calls.filter(([op]) => op === 'conversations.list')).toHaveLength(1);
    // Each chat keeps only its newest chunk until the panel reloads it.
    expect(await read('thread.c1.0')).toBeNull();
    expect(await read('thread.c1.1')).toBeNull();
    expect(ids(await read('thread.c1.2'))).toEqual(ids(range(200, 250)));
    expect(m.lastSeq()).toBe(30);
    await jest.advanceTimersByTimeAsync(3000);
    await flush();
    expect((await read('thread.c1')).chunks.map((c: any) => c.id)).toEqual(['2']);
    m.stop();
  });
});
