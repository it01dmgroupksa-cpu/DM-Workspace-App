import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';

// The chat list and the Calls tab: the directory and pictures saved on the phone, the green
// dots kept fresh, and the call history folded and counted.

const mockRelay = jest.fn<(op: string, data?: any) => Promise<any>>();
jest.mock('../src/messenger/api', () => ({
  relay: (op: string, data?: any) => mockRelay(op, data),
  uploadFile: jest.fn(),
  cancelRemoteUpload: jest.fn(),
  withStatus: (message: string, status: number) => Object.assign(new Error(message), {status}),
}));
// A file system and downloads in memory.
const mockFiles = new Map<string, number>();
const mockFetch = jest.fn<(url: string, path: string) => Promise<{status: number; type: string; size: number}>>();
jest.mock('react-native-blob-util', () => ({
  config: ({path}: {path: string}) => ({
    fetch: async (_method: string, url: string) => {
      const answer = await mockFetch(url, path);
      mockFiles.set(path, answer.size);
      return {info: () => ({status: answer.status, headers: {'Content-Type': answer.type}})};
    },
  }),
  fs: {
    dirs: {DocumentDir: '/docs', CacheDir: '/cache'},
    isDir: async () => true,
    mkdir: async () => {},
    stat: async (path: string) => ({size: mockFiles.get(path) || 0}),
    unlink: async (path: string) => {
      for (const p of [...mockFiles.keys()]) if (p === path || p.startsWith(path + '/')) mockFiles.delete(p);
    },
  },
}));
import {createMessenger} from '../src/messenger/store';
import {wipe} from '../src/messenger/outbox';
import {avatarFile, avatarKey, clearAvatars, keepAvatar, loadAvatars} from '../src/messenger/avatarCache';
import {callDirection, callRows, missedSince} from '../src/messenger/callHistory';
import type {Call} from '../src/messenger/types';

const ME = 'sara@dm.sa';
const direct = (id: string, peer: string) => ({
  id, kind: 'direct', title: '', peer, role: 'member', pinned: false, archived: false,
  unread: 0, memberCount: 2, createdAt: '2026-11-01T00:00:00.000Z',
});
const flush = async () => {
  for (let i = 0; i < 200; i++) await Promise.resolve();
};

beforeEach(async () => {
  jest.useFakeTimers({doNotFake: ['nextTick', 'setImmediate']});
  await AsyncStorage.clear();
  mockRelay.mockReset();
  mockFetch.mockReset();
  mockFiles.clear();
  await clearAvatars();
});
afterEach(() => {
  jest.useRealTimers();
});

describe('the directory on the phone', () => {
  it('shows saved names at once, before the server answers', async () => {
    await AsyncStorage.setItem(
      `messenger.${ME}.directory`,
      JSON.stringify([{user: 'huda@dm.sa', name: 'Huda Saleh', designation: 'Accountant'}]),
    );
    mockRelay.mockRejectedValue(Object.assign(new Error('No connection.'), {status: 0}));
    const m = createMessenger(ME, () => {});
    await m.start();
    await flush();
    expect(m.people.get('huda@dm.sa')).toEqual(expect.objectContaining({name: 'Huda Saleh'}));
    m.stop();
  });

  it("saves the server's directory, without last seen", async () => {
    mockRelay.mockImplementation(async op => {
      if (op === 'bootstrap') return {me: {user: ME, name: 'Sara'}, limits: {}, conversations: [], calls: []};
      if (op === 'directory')
        return {people: [{user: 'omar@dm.sa', name: 'Omar Khan', image: '/files/omar.jpg', lastSeenAt: '2026-12-01T00:00:00Z'}]};
      throw Object.assign(new Error('No connection.'), {status: 0});
    });
    const m = createMessenger(ME, () => {});
    await m.start();
    await flush();
    const saved = JSON.parse((await AsyncStorage.getItem(`messenger.${ME}.directory`)) || '[]');
    expect(saved).toEqual([{user: 'omar@dm.sa', name: 'Omar Khan', image: '/files/omar.jpg'}]);
    m.stop();
    // Signing out on purpose removes it with the chats.
    await wipe(ME);
    expect(await AsyncStorage.getItem(`messenger.${ME}.directory`)).toBeNull();
  });
});

describe('green dots in the chat list', () => {
  it("asks for every direct chat's last seen in one call per 500, at most every 20 seconds", async () => {
    const conversations = [
      ...Array.from({length: 501}, (_, i) => direct(`c${i}`, `p${i}@dm.sa`)),
      direct('a1', 'durar-assistant'),
      {...direct('g1', ''), kind: 'group', peer: null, title: 'Sales'},
    ];
    const asked: string[][] = [];
    mockRelay.mockImplementation(async (op, data) => {
      if (op === 'bootstrap') return {me: {user: ME, name: 'Sara'}, limits: {}, conversations, calls: []};
      if (op === 'presence') {
        asked.push(data.users);
        return {lastSeen: {'p0@dm.sa': '2026-12-05T10:00:00Z'}};
      }
      throw Object.assign(new Error('No connection.'), {status: 0});
    });
    const m = createMessenger(ME, () => {});
    await m.start();
    await flush();
    m.people.set('p0@dm.sa', {user: 'p0@dm.sa', name: 'Omar Khan'});
    await m.refreshListPresence();
    expect(asked.map(a => a.length)).toEqual([500, 1]);
    expect(asked.flat()).not.toContain('durar-assistant');
    expect(m.people.get('p0@dm.sa')?.lastSeenAt).toBe('2026-12-05T10:00:00Z');
    await m.refreshListPresence();
    expect(asked).toHaveLength(2);
    jest.advanceTimersByTime(21_000);
    await m.refreshListPresence();
    expect(asked).toHaveLength(4);
    m.stop();
  });
});

describe('pictures saved on the phone', () => {
  const photo = 'https://erp.example/files/omar.jpg';
  it('keys a photo by its address and a group picture by the group and its file', () => {
    expect(avatarKey(photo + '?v=2')).toBe(photo);
    expect(avatarKey('https://panel.example/api/messenger/v1/files/f1?t=abc', 'g1')).toBe('group:g1:f1');
    expect(avatarKey('https://panel.example/api/messenger/v1/files/f1?t=new', 'g1')).toBe('group:g1:f1');
  });

  it('downloads a picture once, serves the file, and refreshes it after a day', async () => {
    mockFetch.mockResolvedValue({status: 200, type: 'image/jpeg', size: 2000});
    keepAvatar(photo, photo);
    keepAvatar(photo, photo); // shown twice while downloading: one download
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const first = avatarFile(photo);
    expect(first).toMatch(/^file:\/\/\/cache\/messenger-avatars\//);
    keepAvatar(photo, photo);
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    // Saved for the next start.
    jest.advanceTimersByTime(2500);
    await flush();
    expect(JSON.parse((await AsyncStorage.getItem('messenger.avatars')) || '{}')[photo]).toBeTruthy();
    jest.setSystemTime(Date.now() + 25 * 3_600_000);
    keepAvatar(photo, photo);
    await flush();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(avatarFile(photo)).not.toBe(first);
    expect(mockFiles.size).toBe(1); // yesterday's file is gone
  });

  it('keeps nothing that is not a picture', async () => {
    mockFetch.mockResolvedValue({status: 200, type: 'text/html', size: 500});
    keepAvatar(photo, photo);
    await flush();
    expect(avatarFile(photo)).toBeNull();
    expect(mockFiles.size).toBe(0);
  });

  it('reads the saved index on start, and forgets everything on sign-out', async () => {
    await AsyncStorage.setItem('messenger.avatars', JSON.stringify({[photo]: {file: 'abc', at: Date.now(), used: 1, size: 10}}));
    await clearAvatars();
    await AsyncStorage.setItem('messenger.avatars', JSON.stringify({[photo]: {file: 'abc', at: Date.now(), used: 1, size: 10}}));
    await loadAvatars();
    expect(avatarFile(photo)).toBe('file:///cache/messenger-avatars/abc');
    await wipe(ME);
    expect(avatarFile(photo)).toBeNull();
    expect(await AsyncStorage.getItem('messenger.avatars')).toBeNull();
  });
});

describe('the call history', () => {
  const call = (id: string, over: Partial<Call> = {}): Call => ({
    id,
    conversationId: 'd1',
    conversationKind: 'direct',
    video: false,
    startedBy: 'omar@dm.sa',
    startedAt: '2026-12-03T10:00:00.000Z',
    answeredAt: null,
    endedAt: '2026-12-03T10:00:45.000Z',
    endReason: 'missed',
    members: [
      {user: 'omar@dm.sa', state: 'joined'},
      {user: ME, state: 'missed'},
    ],
    ...over,
  });
  const answered = {members: [{user: 'omar@dm.sa', state: 'left'}, {user: ME, state: 'left'}]} as Partial<Call>;

  it('tells outgoing, incoming and missed apart', () => {
    expect(callDirection(call('1'), ME)).toBe('missed');
    expect(callDirection(call('2', answered), ME)).toBe('incoming');
    expect(callDirection(call('3', {startedBy: ME}), ME)).toBe('outgoing');
    // Still ringing: not missed yet.
    expect(callDirection(call('4', {endedAt: null}), ME)).toBe('incoming');
  });

  it('folds calls one after another from the same chat, same kind, same day', () => {
    const rows = callRows(
      [
        call('a', {startedAt: '2026-12-03T10:05:00.000Z'}),
        call('b'),
        call('c', answered),
        call('d', {conversationId: 'd2'}),
        call('e', {startedAt: '2026-12-02T10:00:00.000Z'}),
      ],
      ME,
    );
    expect(rows.map(r => [r.key, r.count, r.direction])).toEqual([
      ['a', 2, 'missed'],
      ['c', 1, 'incoming'],
      ['d', 1, 'missed'],
      ['e', 1, 'missed'],
    ]);
  });

  it('counts calls that rang out since the tab was last opened', () => {
    const seen = Date.parse('2026-12-03T09:00:00.000Z');
    const declined = {members: [{user: 'omar@dm.sa', state: 'joined'}, {user: ME, state: 'declined'}]} as Partial<Call>;
    const list = [call('1'), call('2', declined), call('3', {startedAt: '2026-12-03T08:00:00.000Z'}), call('4', answered)];
    expect(missedSince(list, ME, seen)).toBe(1);
    expect(missedSince(list, ME, null)).toBe(0);
  });
});
