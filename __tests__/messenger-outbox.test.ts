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
import {cancelRemoteUpload, uploadFile} from '../src/messenger/api';
import {createMessenger} from '../src/messenger/store';
import {backoff, transient} from '../src/messenger/outbox';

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
