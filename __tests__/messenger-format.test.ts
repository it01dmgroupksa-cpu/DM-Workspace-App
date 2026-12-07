import {describe, expect, it} from '@jest/globals';
import {preview, systemText, ticks} from '../src/messenger/format';
import type {Conversation, Message, Person} from '../src/messenger/types';

const me = 'me@dm.sa';
const people = new Map<string, Person>([
  ['sara@dm.sa', {user: 'sara@dm.sa', name: 'Sara Ali'}],
]);
const message = (over: Partial<Message> = {}): Message => ({
  id: 'm1',
  conversationId: 'c1',
  sender: me,
  kind: 'text',
  body: 'hello',
  createdAt: '2026-11-05T10:00:00.000Z',
  reactions: [],
  ...over,
});
const conv = (over: Partial<Conversation> = {}): Conversation => ({
  id: 'c1',
  kind: 'direct',
  title: '',
  peer: 'sara@dm.sa',
  role: 'member',
  pinned: false,
  archived: false,
  unread: 0,
  memberCount: 2,
  createdAt: '2026-11-01T00:00:00.000Z',
  ...over,
});

describe('ticks', () => {
  it('goes sent, delivered, read as the other side catches up', () => {
    expect(ticks(message(), conv())).toBe('sent');
    expect(
      ticks(message(), conv({othersDeliveredAt: '2026-11-05T10:00:01.000Z'})),
    ).toBe('delivered');
    expect(
      ticks(message(), conv({othersReadAt: '2026-11-05T10:00:02.000Z'})),
    ).toBe('read');
  });
  it('shows local states and nothing for system or deleted messages', () => {
    expect(ticks(message({pending: true}), conv())).toBe('pending');
    expect(ticks(message({failed: true}), conv())).toBe('failed');
    expect(ticks(message({kind: 'system'}), conv())).toBeNull();
    expect(ticks(message({deleted: true}), conv())).toBeNull();
  });
});

describe('call entries', () => {
  const call = (sender: string, reason: string) =>
    systemText(
      {
        sender,
        body: JSON.stringify({
          event: 'call',
          video: false,
          reason,
          seconds: 75,
        }),
      },
      me,
      people,
    );
  it('reads as a missed call to the person called, and no answer to the caller', () => {
    expect(call('sara@dm.sa', 'missed')).toBe(
      'Missed voice call from Sara Ali',
    );
    expect(call(me, 'missed')).toBe('Voice call · No answer');
    expect(call(me, 'completed')).toBe('Voice call · 1:15');
  });
  it('tells the caller the person was busy (they were on another call)', () => {
    const body = JSON.stringify({event: 'call', video: true, reason: 'missed', seconds: 0, busy: true});
    expect(systemText({sender: me, body}, me, people)).toBe('Video call · Busy');
    expect(systemText({sender: 'sara@dm.sa', body}, me, people)).toBe(
      'Missed video call from Sara Ali',
    );
  });
});

describe('chat list preview', () => {
  it('names the sender in groups and labels attachments', () => {
    const last = {
      id: 'm',
      sender: 'sara@dm.sa',
      at: '2026-11-05T10:00:00.000Z',
    };
    expect(
      preview(
        conv({
          kind: 'group',
          last: {...last, kind: 'text', body: '*Done* today'},
        }),
        me,
        people,
      ),
    ).toBe('Sara: Done today');
    expect(
      preview(
        conv({last: {...last, kind: 'text', body: '**Done** today, 2**3**4'}}),
        me,
        people,
      ),
    ).toBe('Done today, 2**3**4');
    expect(preview(conv({last: {...last, kind: 'voice'}}), me, people)).toBe(
      '🎤 Voice message',
    );
    expect(
      preview(conv({last: {...last, kind: 'text', deleted: true}}), me, people),
    ).toBe('This message was deleted');
  });
});

import {chatMatches, groupCaller, lastTicks, typingText} from '../src/messenger/format';

describe('chat list', () => {
  const omar = 'omar@dm.sa';
  const many = new Map<string, Person>([
    ...people,
    [omar, {user: omar, name: 'Omar Khan'}],
    ['mona@dm.sa', {user: 'mona@dm.sa', name: 'Mona Saleh'}],
  ]);
  const last = (over: object) => ({id: 'l1', sender: me, kind: 'text', body: 'hi', at: '2026-11-05T10:00:00.000Z', ...over});

  it('labels videos, stickers and air ticket cards in the preview', () => {
    // No caption (body ''): the label.
    expect(preview(conv({last: last({kind: 'file', file: 'site visit.MP4', body: ''})}), me, people)).toBe('🎥 Video');
    expect(preview(conv({last: last({kind: 'file', file: 'quote.pdf', body: ''})}), me, people)).toBe('📄 quote.pdf');
    expect(preview(conv({last: last({kind: 'image', sticker: true})}), me, people)).toBe('🖼️ Sticker');
    expect(
      preview(conv({last: last({body: '✈️ Air ticket for approval: Ali\nRUH → DXB\n1) Saudia 900 SAR'})}), me, people),
    ).toBe('✈️ Air ticket for approval: Ali');
  });

  it('says who is typing in a group, and just "typing…" in a direct chat', () => {
    expect(typingText([], many, true)).toBe('');
    expect(typingText([omar], many, false)).toBe('typing…');
    expect(typingText([omar], many, true)).toBe('Omar is typing…');
    expect(typingText([omar, 'sara@dm.sa'], many, true)).toBe('Omar and Sara are typing…');
    expect(typingText([omar, 'sara@dm.sa', 'mona@dm.sa'], many, true)).toBe('3 people are typing…');
  });

  it('shows ticks only on my own last message', () => {
    expect(lastTicks(conv({last: last({sender: 'sara@dm.sa'})}), me)).toBeNull();
    expect(lastTicks(conv({last: last({})}), me)).toBe('sent');
    expect(lastTicks(conv({last: last({}), othersDeliveredAt: '2026-11-05T10:00:01.000Z'}), me)).toBe('delivered');
    expect(lastTicks(conv({last: last({}), othersReadAt: '2026-11-05T10:00:01.000Z'}), me)).toBe('read');
    expect(lastTicks(conv({last: last({kind: 'system'})}), me)).toBeNull();
    expect(lastTicks(conv({last: last({deleted: true})}), me)).toBeNull();
  });

  it('filters chats by All, Unread and Groups', () => {
    expect(chatMatches(conv(), 'all')).toBe(true);
    expect(chatMatches(conv(), 'unread')).toBe(false);
    expect(chatMatches(conv({unread: 2}), 'unread')).toBe(true);
    expect(chatMatches(conv({markedUnread: true}), 'unread')).toBe(true);
    expect(chatMatches(conv(), 'groups')).toBe(false);
    expect(chatMatches(conv({kind: 'group'}), 'groups')).toBe(true);
  });

  it('a group call rings with the group and who is calling', () => {
    expect(groupCaller('Sales Team', 'Omar Khan')).toBe('Sales Team · Omar Khan');
    expect(groupCaller('', 'Omar Khan')).toBe('Omar Khan');
  });
});

import {nameFromUser, personOf, shortName} from '../src/messenger/format';

describe('names in lists', () => {
  const group = conv({kind: 'group', title: 'Sales', peer: null});
  const at = '2026-11-05T10:00:00.000Z';

  it('shows a caption sent with a photo, video or file instead of the bare label', () => {
    const last = (over: object) => ({id: 'l1', sender: me, at, ...over}) as any;
    expect(preview(conv({last: last({kind: 'image', body: 'The *new* site'})}), me, people)).toBe('📷 The new site');
    expect(preview(conv({last: last({kind: 'image', body: ''})}), me, people)).toBe('📷 Photo');
    expect(preview(conv({last: last({kind: 'file', file: 'visit.mp4', body: 'Walkthrough'})}), me, people)).toBe('🎥 Walkthrough');
    expect(preview(conv({last: last({kind: 'file', file: 'quote.pdf', body: 'Signed copy'})}), me, people)).toBe('📄 Signed copy');
    expect(preview(conv({last: last({kind: 'voice', body: ''})}), me, people)).toBe('🎤 Voice message');
  });

  it('uses first names in a group, adding the next name when two people share one', () => {
    const two = new Map<string, Person>([
      ['m1@dm.sa', {user: 'm1@dm.sa', name: 'Mohammed Ali Hassan'}],
      ['m2@dm.sa', {user: 'm2@dm.sa', name: 'Mohammed Saeed'}],
      ['m3@dm.sa', {user: 'm3@dm.sa', name: 'Mohammed Ali Omar'}],
      ['m4@dm.sa', {user: 'm4@dm.sa', name: 'Mohammed bin Salman'}],
      ['f@dm.sa', {user: 'f@dm.sa', name: 'Fatima Noor'}],
    ]);
    expect(shortName(two, 'f@dm.sa')).toBe('Fatima');
    expect(shortName(two, 'm2@dm.sa')).toBe('Mohammed Saeed');
    // Two "Mohammed Ali": the last name tells them apart.
    expect(shortName(two, 'm1@dm.sa')).toBe('Mohammed Hassan');
    expect(shortName(two, 'm3@dm.sa')).toBe('Mohammed Omar');
    expect(shortName(two, 'm4@dm.sa')).toBe('Mohammed bin Salman');
    const last = {id: 'l1', sender: 'm2@dm.sa', kind: 'text', body: 'On my way', at};
    expect(preview({...group, last}, me, two)).toBe('Mohammed Saeed: On my way');
    expect(typingText(['f@dm.sa', 'm2@dm.sa'], two, true)).toBe('Fatima and Mohammed Saeed are typing…');
    // Someone new with the same first name: worked out again for the bigger map.
    const one = new Map<string, Person>([['a@dm.sa', {user: 'a@dm.sa', name: 'Ahmed Khan'}]]);
    expect(shortName(one, 'a@dm.sa')).toBe('Ahmed');
    one.set('b@dm.sa', {user: 'b@dm.sa', name: 'Ahmed Yousef'});
    expect(shortName(one, 'a@dm.sa')).toBe('Ahmed Khan');
  });

  it('makes a readable name for someone the phone does not know yet', () => {
    expect(nameFromUser('omar.khan@dm.sa')).toBe('Omar Khan');
    expect(nameFromUser('ALI_SAEED@dm.sa')).toBe('Ali Saeed');
    expect(personOf(new Map(), 'mona-saleh@dm.sa').name).toBe('Mona Saleh');
    expect(nameFromUser('@')).toBe('@');
  });
});
