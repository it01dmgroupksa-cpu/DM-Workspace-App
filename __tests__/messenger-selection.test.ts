import {describe, expect, it} from '@jest/globals';
import {
  canDeleteForEveryone,
  canEdit,
  chronological,
  copyText,
  forwardable,
  selectable,
  selectionKey,
  stamp,
} from '../src/messenger/selection';
import type {Message} from '../src/messenger/types';

// The rules for selecting messages in a chat (selection.ts), kept pure.

const ME = 'me@dm.sa';
const people = new Map([
  ['sara@dm.sa', {user: 'sara@dm.sa', name: 'Sara Ali'}],
  [ME, {user: ME, name: 'Dana Me'}],
]);
// Times on this phone's clock, so the copied stamps don't depend on the time zone.
const at = (d: number, h: number, min: number) => new Date(2026, 11, d, h, min).toISOString();
const msg = (over: Partial<Message>): Message => ({
  id: 'x',
  conversationId: 'd1',
  sender: 'sara@dm.sa',
  kind: 'text',
  body: '',
  createdAt: at(1, 9, 0),
  reactions: [],
  ...over,
});

describe('selecting messages', () => {
  it('lets real messages be selected, not notices, deleted messages or approval cards', () => {
    expect(selectable(msg({body: 'hi'}))).toBe(true);
    expect(selectable(msg({kind: 'image', body: ''}))).toBe(true);
    expect(selectable(msg({pending: true, sender: ME}))).toBe(true);
    expect(selectable(msg({kind: 'system', body: 'joined'}))).toBe(false);
    expect(selectable(msg({deleted: true}))).toBe(false);
    expect(
      selectable(msg({sender: 'durar-assistant', agent: {chatId: 'c', requestId: 'r1'}})),
    ).toBe(false);
    expect(
      selectable(msg({approval: {doctype: 'Travel Request', name: 'TR-1', state: 'Pending'}})),
    ).toBe(false);
  });

  it('keys my message on its way by its clientId, so it stays selected once sent', () => {
    expect(selectionKey(msg({id: 'local-c1', clientId: 'c1', sender: ME}), ME)).toBe('cc1');
    expect(selectionKey(msg({id: 'm9', clientId: 'c1', sender: ME}), ME)).toBe('cc1');
    expect(selectionKey(msg({id: 'm9', clientId: 'c1'}), ME)).toBe('m9');
  });

  it("doesn't forward a message still on its way", () => {
    expect(forwardable(msg({body: 'a'}))).toBe(true);
    expect(forwardable(msg({body: 'a', pending: true}))).toBe(false);
    expect(forwardable(msg({body: 'a', failed: true}))).toBe(false);
  });

  it('copies one message as its text alone', () => {
    expect(copyText([msg({body: 'Just this'})], people)).toBe('Just this');
  });

  it('copies several as WhatsApp does: time and sender, oldest first, skipping ones without text', () => {
    const text = copyText(
      [
        msg({id: 'b', sender: ME, body: 'Second', createdAt: at(1, 14, 5)}),
        msg({id: 'p', kind: 'image', body: '', createdAt: at(1, 12, 0)}),
        msg({id: 'a', body: 'First\nline two', createdAt: at(1, 9, 30)}),
        msg({id: 'c', kind: 'image', body: 'A caption', createdAt: at(2, 8, 0)}),
      ],
      people,
    );
    expect(text).toBe(
      '[01/12/2026, 09:30] Sara Ali: First\nline two\n' +
        '[01/12/2026, 14:05] Dana Me: Second\n' +
        '[02/12/2026, 08:00] Sara Ali: A caption',
    );
    expect(stamp(at(9, 7, 3))).toBe('[09/12/2026, 07:03]');
  });

  it('orders by time, keeping the given order on equal times', () => {
    const t = at(1, 9, 0);
    const list = [
      msg({id: '2', createdAt: at(1, 10, 0)}),
      msg({id: '1a', createdAt: t}),
      msg({id: '1b', createdAt: t}),
    ];
    expect(chronological(list).map(m => m.id)).toEqual(['1a', '1b', '2']);
  });

  it('offers Delete for everyone only when every message is mine, sent and recent', () => {
    const now = Date.now();
    const recent = new Date(now - 60_000).toISOString();
    const old = new Date(now - 49 * 3_600_000).toISOString();
    const mine = (over: Partial<Message>) => msg({sender: ME, body: 'x', createdAt: recent, ...over});
    expect(canDeleteForEveryone([mine({id: 'a'}), mine({id: 'b'})], ME, 48, false, now)).toBe(true);
    // Someone else's among them.
    expect(canDeleteForEveryone([mine({id: 'a'}), msg({createdAt: recent})], ME, 48, false, now)).toBe(false);
    // Too old, deleted, not sent, or the chat left.
    expect(canDeleteForEveryone([mine({createdAt: old})], ME, 48, false, now)).toBe(false);
    expect(canDeleteForEveryone([mine({deleted: true})], ME, 48, false, now)).toBe(false);
    expect(canDeleteForEveryone([mine({pending: true})], ME, 48, false, now)).toBe(false);
    expect(canDeleteForEveryone([mine({})], ME, 48, true, now)).toBe(false);
    expect(canDeleteForEveryone([], ME, 48, false, now)).toBe(false);
  });

  it('edits only my recent text message, or the caption of my recent photo or file', () => {
    const now = Date.now();
    const recent = new Date(now - 60_000).toISOString();
    const old = new Date(now - 16 * 60_000).toISOString();
    expect(canEdit(msg({sender: ME, createdAt: recent}), ME, 15, now)).toBe(true);
    expect(canEdit(msg({createdAt: recent}), ME, 15, now)).toBe(false);
    expect(canEdit(msg({sender: ME, createdAt: old}), ME, 15, now)).toBe(false);
    // Captions: photos and files, within the same time; not stickers, voice notes or polls.
    expect(canEdit(msg({sender: ME, kind: 'image', createdAt: recent}), ME, 15, now)).toBe(true);
    expect(canEdit(msg({sender: ME, kind: 'file', createdAt: recent}), ME, 15, now)).toBe(true);
    expect(canEdit(msg({sender: ME, kind: 'image', createdAt: old}), ME, 15, now)).toBe(false);
    expect(canEdit(msg({kind: 'image', createdAt: recent}), ME, 15, now)).toBe(false);
    expect(canEdit(msg({sender: ME, kind: 'image', sticker: true, createdAt: recent}), ME, 15, now)).toBe(false);
    expect(canEdit(msg({sender: ME, kind: 'voice', createdAt: recent}), ME, 15, now)).toBe(false);
    expect(canEdit(msg({sender: ME, kind: 'poll', createdAt: recent}), ME, 15, now)).toBe(false);
    expect(canEdit(msg({sender: ME, kind: 'image', pending: true, createdAt: recent}), ME, 15, now)).toBe(false);
  });
});
