import {describe, expect, it} from '@jest/globals';
import {DEFAULT_BOTS, readBots, serviceChats, servicesUnread} from '../src/messenger/services';

const conv = (id: string, peer: string | null, more: any = {}): any => ({id, kind: 'direct', peer, unread: 0, archived: false, ...more});

describe('the Services tab', () => {
  it('takes the bots from the panel, and the two everyone has from an older one', () => {
    expect(readBots(['a', 3, '', 'b'])).toEqual(['a', 'b']);
    expect(readBots(undefined)).toEqual(DEFAULT_BOTS);
    expect(readBots([])).toEqual(DEFAULT_BOTS);
  });

  it('lists only chats with a bot, General requests first, archived ones too', () => {
    const chats = serviceChats(
      [
        conv('1', 'new-bot', {unread: 4}),
        conv('2', 'sara@dm.sa', {unread: 9}),
        conv('3', 'durar-assistant', {archived: true}),
        conv('4', null),
        conv('5', 'durar-requests', {unread: 1}),
        conv('6', null, {kind: 'group', unread: 7}),
      ],
      ['durar-assistant', 'new-bot', 'durar-requests'],
    );
    expect(chats.map(c => c.id)).toEqual(['5', '3', '1']);
    expect(servicesUnread(chats)).toBe(5);
  });
});
