import {describe, expect, it, jest} from '@jest/globals';

const mockRelay = jest.fn<(op: string, data?: any) => Promise<any>>();
jest.mock('../src/messenger/api', () => ({
  relay: (op: string, data?: any) => mockRelay(op, data),
}));
import {
  appendOlder,
  before,
  cursorOf,
  fetchMedia,
  freshFileOf,
  hostOf,
  inGallery,
  linksOf,
  notAvailable,
  snapTarget,
} from '../src/messenger/media';
import type {Message, Person} from '../src/messenger/types';

const at = (minute: number) =>
  new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();
const msg = (id: string, minute: number, extra: Partial<Message> = {}): Message => ({
  id,
  conversationId: 'g1',
  sender: 'omar@dm.sa',
  kind: 'image',
  body: '',
  createdAt: at(minute),
  reactions: [],
  file: {name: id + '.jpg', mime: 'image/jpeg', size: 10, url: 'https://p/f/' + id},
  ...extra,
});

describe('the gallery', () => {
  it('holds photos and videos already sent, not stickers, voice notes, PDFs or files', () => {
    expect(inGallery(msg('photo', 1))).toBe(true);
    expect(
      inGallery(msg('video', 1, {kind: 'file', file: {name: 'v.mp4', mime: 'video/mp4', size: 1, url: 'u'}})),
    ).toBe(true);
    expect(inGallery(msg('sticker', 1, {sticker: true}))).toBe(false);
    expect(
      inGallery(msg('voice', 1, {kind: 'voice', file: {name: 'a.m4a', mime: 'video/mp4', size: 1, url: 'u'}})),
    ).toBe(false);
    expect(
      inGallery(msg('pdf', 1, {kind: 'file', file: {name: 'q.pdf', mime: 'application/pdf', size: 1, url: 'u'}})),
    ).toBe(false);
    expect(inGallery(msg('sending', 1, {pending: true}))).toBe(false);
    expect(inGallery(msg('nolink', 1, {file: {name: 'x.jpg', mime: 'image/jpeg', size: 1}}))).toBe(false);
    expect(inGallery(msg('gone', 1, {deleted: true}))).toBe(false);
    expect(inGallery(msg('text', 1, {kind: 'text', file: null}))).toBe(false);
  });

  it('adds only older pages at the end, newest first, once each', () => {
    const pages = [msg('c', 30), msg('b', 20)];
    const next = appendOlder(pages, [msg('b', 20), msg('a1', 5), msg('c', 30), msg('new', 40), msg('a2', 10), msg('a1', 5)]);
    expect(next.map(m => m.id)).toEqual(['c', 'b', 'a2', 'a1']);
    // Nothing older: the same list, so the viewer doesn't re-render for nothing.
    expect(appendOlder(next, [msg('new', 40)])).toBe(next);
  });

  it('orders like the panel: by time to the microsecond, then by id', () => {
    const a = msg('a', 1, {cursor: '2026-12-01T09:01:00.000001Z'});
    const b = msg('b', 1, {cursor: '2026-12-01T09:01:00.000002Z'});
    expect(before(a, b)).toBe(true);
    expect(before(msg('x', 1), msg('y', 1))).toBe(true);
    expect(before(msg('y', 1), msg('x', 1))).toBe(false);
    expect(cursorOf(msg('z', 2))).toEqual({at: at(2), id: 'z'});
    expect(cursorOf(a)).toEqual({at: '2026-12-01T09:01:00.000001Z', id: 'a'});
  });

  it('turns the page on a long or fast swipe, and never past either end', () => {
    // Older pages are to the left: a swipe to the right goes to a higher index.
    expect(snapTarget(1, 3, 120, 0, 400)).toBe(2);
    expect(snapTarget(1, 3, -120, 0, 400)).toBe(0);
    expect(snapTarget(1, 3, 40, 0, 400)).toBe(1);
    expect(snapTarget(1, 3, 30, 900, 400)).toBe(2);
    expect(snapTarget(1, 3, -30, -900, 400)).toBe(0);
    expect(snapTarget(2, 3, 300, 0, 400)).toBe(2);
    expect(snapTarget(0, 3, -300, 0, 400)).toBe(0);
  });
});

describe('links', () => {
  it('finds the web addresses a message underlines', () => {
    expect(linksOf('See https://dm.sa/report. and http://maps.example/x?y=1, thanks')).toEqual([
      'https://dm.sa/report',
      'http://maps.example/x?y=1',
    ]);
    expect(linksOf('no address here')).toEqual([]);
    expect(hostOf('https://maps.example:8080/x?y=1')).toBe('maps.example:8080');
  });
});

describe('messages.media', () => {
  it('asks for one kind a page at a time and learns the senders', async () => {
    const people = new Map<string, Person>([
      ['omar@dm.sa', {user: 'omar@dm.sa', employee: 'E1', name: 'Omar (ERP)'}],
    ]);
    mockRelay.mockResolvedValueOnce({
      messages: [msg('a', 1)],
      more: true,
      cursor: {at: at(1), id: 'a'},
      counts: {media: 70, docs: 2, links: 3},
      people: {
        'omar@dm.sa': {user: 'omar@dm.sa', employee: 'E1', name: 'Omar (panel)'},
        'lina@dm.sa': {user: 'lina@dm.sa', employee: 'E2', name: 'Lina'},
      },
    });
    const page = await fetchMedia(people, 'g1', 'media', {limit: 6});
    expect(mockRelay).toHaveBeenLastCalledWith('messages.media', {conversationId: 'g1', kind: 'media', limit: 6});
    expect(page).toMatchObject({more: true, cursor: {at: at(1), id: 'a'}, counts: {media: 70}});
    // The ERP directory's names win; new people are added.
    expect(people.get('omar@dm.sa')?.name).toBe('Omar (ERP)');
    expect(people.get('lina@dm.sa')?.name).toBe('Lina');

    mockRelay.mockResolvedValueOnce({messages: [], more: false, cursor: null});
    const older = await fetchMedia(people, 'g1', 'docs', {before: {at: at(1), id: 'a'}});
    expect(mockRelay).toHaveBeenLastCalledWith('messages.media', {
      conversationId: 'g1',
      kind: 'docs',
      before: {at: at(1), id: 'a'},
    });
    expect(older).toEqual({messages: [], more: false, cursor: null, counts: undefined});
  });

  it('tells an older server apart from other errors', () => {
    expect(notAvailable(new Error('This messenger operation is not available'))).toBe(true);
    expect(notAvailable(new Error('This chat is not available.'))).toBe(false);
  });

  it('signs a link again only where the app can', async () => {
    expect(freshFileOf({})).toBeUndefined();
    const store = {
      calls: 0,
      async freshFile(m: Message) {
        this.calls++;
        return {...m.file!, url: 'https://p/new'};
      },
    };
    const fresh = freshFileOf(store)!;
    expect((await fresh(msg('a', 1))).url).toBe('https://p/new');
    expect(store.calls).toBe(1);
  });
});
