import {describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import {Text} from 'react-native';

// The chat list draws: filter chips, ticks on my last message, who is typing in a
// group, the Archived row's unread count, and the empty state's button.

const ME = 'me@dm.sa';
const mockConvs = new Map<string, any>([
  ['d1', {id: 'd1', kind: 'direct', peer: 'sara@dm.sa', role: 'member', pinned: false, archived: false, unread: 0, memberCount: 2, createdAt: '2026-11-01T00:00:00Z', othersReadAt: '2026-12-03T09:00:00Z', last: {id: 'l1', sender: ME, kind: 'text', body: 'See you', at: '2026-12-03T08:00:00Z'}}],
  ['g1', {id: 'g1', kind: 'group', title: 'Sales', role: 'member', pinned: false, archived: false, unread: 3, memberCount: 5, createdAt: '2026-11-01T00:00:00Z', last: {id: 'l2', sender: 'omar@dm.sa', kind: 'file', file: 'visit.mp4', at: '2026-12-03T08:30:00Z'}}],
  ['a1', {id: 'a1', kind: 'group', title: 'Old', role: 'member', pinned: false, archived: true, unread: 1, memberCount: 3, createdAt: '2026-11-01T00:00:00Z'}],
]);
const mockMessenger: any = {
  me: ME,
  convs: mockConvs,
  people: new Map([
    ['sara@dm.sa', {user: 'sara@dm.sa', name: 'Sara Ali'}],
    ['omar@dm.sa', {user: 'omar@dm.sa', name: 'Omar Khan'}],
  ]),
  typing: new Map([['g1', new Map([['omar@dm.sa', 1]])]]),
  liveCalls: new Map(),
  state: {ready: true, error: '', active: null, limits: {}, agent: null, connection: 'online'},
  isBlocked: () => false,
  draftOf: () => '',
  pendingCount: () => 0,
  settings: jest.fn(async () => {}),
  markChatRead: jest.fn(),
  resync: jest.fn(async () => {}),
};
jest.mock('../src/messenger/store', () => ({
  useMessenger: () => ({messenger: mockMessenger, version: 1}),
}));
jest.mock('../src/messenger/session', () => ({useChatSession: () => ({signOut: jest.fn()})}));
jest.mock('../src/messenger/api', () => ({relay: jest.fn(async () => ({results: []}))}));
jest.mock('../src/messenger/components/ConnectionBar', () => ({ConnectionBar: () => null}));
jest.mock('../src/messenger/components/Avatar', () => ({Avatar: () => null}));

import {ChatsScreen} from '../src/messenger/screens/ChatsScreen';

const texts = (r: ReactTestRenderer) =>
  r.root.findAllByType(Text).map(t => [t.props.children].flat(3).filter(x => typeof x === 'string' || typeof x === 'number').join(''));

describe('chat list screen', () => {
  it('draws the chips, ticks, typing, preview labels and archived count', async () => {
    let r!: ReactTestRenderer;
    const navigation: any = {navigate: jest.fn(), canGoBack: () => false, goBack: jest.fn()};
    await act(async () => {
      r = create(<ChatsScreen navigation={navigation} route={{} as any} />);
    });
    const all = texts(r);
    expect(all).toEqual(expect.arrayContaining(['All', 'Unread', 'Groups', 'Omar is typing…', 'See you', 'Archived', '1']));
    // My last message in the direct chat was read: blue double tick.
    expect(r.root.findAll(n => n.props.accessibilityLabel === 'read').length).toBeGreaterThan(0);
    // Sign out moved into the ⋮ menu.
    expect(r.root.findAll(n => n.props.accessibilityLabel === 'Sign out of Messenger')).toHaveLength(0);
    expect(r.root.findAll(n => n.props.accessibilityLabel === 'More options').length).toBeGreaterThan(0);
  });

  it('draws each row on a solid background, so a swipe action never shows through the names', async () => {
    let r!: ReactTestRenderer;
    const navigation: any = {navigate: jest.fn(), canGoBack: () => false, goBack: jest.fn()};
    await act(async () => {
      r = create(<ChatsScreen navigation={navigation} route={{} as any} />);
    });
    const rows = r.root.findAll(n => typeof n.type === 'string' && n.props.accessibilityLabel === 'Chat: Sara Ali');
    expect(rows.length).toBeGreaterThan(0);
    const style = Object.assign({}, ...[rows[0].props.style].flat(5).filter(Boolean));
    expect(style.backgroundColor).toBe('#fff');
  });
});
