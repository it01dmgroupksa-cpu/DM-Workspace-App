import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import {Alert, Text, TextInput} from 'react-native';

// Group info: back to the chat list after exiting (or being removed, or the group going),
// members in order with a search field, a member's profile instead of a chat straight away,
// "Edit group info" hiding the edit controls, explicit Save / Cancel, and mute choices.

const ME = 'me@dm.sa';
const mockConvs = new Map<string, any>();
const mockPeople = new Map<string, any>([[ME, {user: ME, name: 'Me Myself'}]]);
const mockMembers: {user: string; role: 'admin' | 'member'}[] = [];
const mockMessenger: any = {
  me: ME,
  convs: mockConvs,
  people: mockPeople,
  state: {limits: {callsEnabled: true}},
  isBlocked: () => false,
  settings: jest.fn(async () => {}),
  groupAction: jest.fn(async () => ({})),
  openDirect: jest.fn(async () => 'direct1'),
  block: jest.fn(async () => {}),
  unblock: jest.fn(async () => {}),
};
jest.mock('../src/messenger/store', () => ({
  useMessenger: () => ({messenger: mockMessenger, version: 1}),
}));
jest.mock('../src/messenger/api', () => ({
  relay: jest.fn(async (operation: string) =>
    operation === 'conversations.members' ? {members: mockMembers, people: {}} : {},
  ),
  uploadGroupImage: jest.fn(async () => ({id: 'file1'})),
}));
const mockStart = jest.fn();
jest.mock('../src/messenger/calls', () => ({
  useCalls: () => ({start: mockStart, join: jest.fn(), current: null}),
}));
jest.mock('@react-navigation/native', () => {
  const {useEffect} = require('react');
  return {useFocusEffect: (effect: () => void) => useEffect(effect, [effect])};
});
jest.mock('../src/messenger/components/Avatar', () => ({Avatar: () => null}));
jest.mock('../src/messenger/components/ReportModal', () => ({ReportModal: () => null}));
jest.mock('../src/messenger/screens/MediaScreen', () => ({MediaRow: () => null}));
jest.mock('../src/messenger/groupPhoto', () => ({pickGroupPhoto: jest.fn(async () => null)}));

import {InfoScreen} from '../src/messenger/screens/InfoScreen';

const group = (extra: object = {}) => ({
  id: 'g1',
  kind: 'group',
  title: 'Sales',
  description: 'Targets',
  role: 'member',
  pinned: false,
  archived: false,
  unread: 0,
  memberCount: 3,
  createdAt: '2026-11-01T00:00:00Z',
  ...extra,
});
const nav = (): any => ({
  navigate: jest.fn(),
  push: jest.fn(),
  goBack: jest.fn(),
  popToTop: jest.fn(),
});
const drawn: ReactTestRenderer[] = [];
async function draw(navigation: any) {
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(<InfoScreen navigation={navigation} route={{key: 'i', name: 'Info', params: {id: 'g1'}} as any} />);
  });
  drawn.push(r);
  return r;
}
const redraw = async (r: ReactTestRenderer, navigation: any) =>
  act(async () => {
    r.update(<InfoScreen navigation={navigation} route={{key: 'i', name: 'Info', params: {id: 'g1'}} as any} />);
  });
const texts = (r: ReactTestRenderer) =>
  r.root
    .findAllByType(Text)
    .map(t => [t.props.children].flat(3).filter(x => typeof x === 'string' || typeof x === 'number').join(''));
const byLabel = (r: ReactTestRenderer, label: string) =>
  r.root.findAll(n => typeof n.props.onPress === 'function' && n.props.accessibilityLabel === label);
const press = async (r: ReactTestRenderer, label: string) => {
  const [node] = byLabel(r, label);
  if (!node) throw new Error(`nothing labelled ${label}`);
  await act(async () => {
    await node.props.onPress();
  });
};
// The sheet's rows are Pressables holding the label as text.
const pressRow = async (r: ReactTestRenderer, label: string) => {
  const row = r.root.findAll(
    n => typeof n.props.onPress === 'function' && n.findAllByType(Text).some(t => t.props.children === label),
  ).at(-1); // the innermost: the sheet's backdrop holds every row too
  if (!row) throw new Error(`no row ${label}`);
  await act(async () => {
    await row.props.onPress();
  });
};
// Alert: the destructive button (Exit, Remove) is pressed.
let alertSpy: any;
beforeEach(() => {
  jest.clearAllMocks();
  mockConvs.clear();
  mockMembers.length = 0;
  mockMessenger.groupAction.mockImplementation(async () => ({}));
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons?: any[]) => {
    buttons?.find(b => b.style === 'destructive')?.onPress?.();
  });
});
afterEach(async () => {
  alertSpy.mockRestore();
  await act(async () => {
    while (drawn.length) drawn.pop()!.unmount();
  });
});

describe('leaving a group goes back to the chat list', () => {
  it('Exit group: leaves, then pops to the chat list', async () => {
    mockConvs.set('g1', group());
    mockMessenger.groupAction.mockImplementation(async (op: string) => {
      if (op === 'groups.leave') mockConvs.set('g1', group({left: true}));
      return {};
    });
    const navigation = nav();
    const r = await draw(navigation);
    await press(r, 'Exit group');
    expect(mockMessenger.groupAction).toHaveBeenCalledWith('groups.leave', {conversationId: 'g1'});
    expect(navigation.popToTop).toHaveBeenCalledTimes(1);
    // The phone then learns the group is left: still only one trip back.
    await redraw(r, navigation);
    expect(navigation.popToTop).toHaveBeenCalledTimes(1);
  });

  it('a failed exit stays on the screen and says why', async () => {
    mockConvs.set('g1', group());
    mockMessenger.groupAction.mockImplementation(async () => {
      throw new Error('No connection');
    });
    const navigation = nav();
    const r = await draw(navigation);
    await press(r, 'Exit group');
    expect(navigation.popToTop).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalledWith('Messenger', 'No connection');
  });

  it('removed by an admin while looking at it: back to the list', async () => {
    mockConvs.set('g1', group());
    const navigation = nav();
    const r = await draw(navigation);
    mockConvs.set('g1', group({left: true}));
    await redraw(r, navigation);
    expect(navigation.popToTop).toHaveBeenCalledTimes(1);
  });

  it('the group deleted: back to the list', async () => {
    mockConvs.set('g1', group());
    const navigation = nav();
    const r = await draw(navigation);
    mockConvs.delete('g1');
    await redraw(r, navigation);
    expect(navigation.popToTop).toHaveBeenCalledTimes(1);
  });

  it('opening the info of a group I already left stays put', async () => {
    mockConvs.set('g1', group({left: true}));
    const navigation = nav();
    const r = await draw(navigation);
    await redraw(r, navigation);
    expect(navigation.popToTop).not.toHaveBeenCalled();
  });
});

describe('members', () => {
  const add = (user: string, name: string, role: 'admin' | 'member' = 'member') => {
    mockPeople.set(user, {user, name, employee: 'E-' + name});
    mockMembers.push({user, role});
  };

  it('admins first, then You, then by name; a search field past 8 members', async () => {
    mockConvs.set('g1', group());
    add('zed@dm.sa', 'Zed Admin', 'admin');
    add(ME, 'Me Myself');
    for (const n of ['Huda', 'bader', 'Carla', 'Omar', 'Nour', 'Ali', 'Sami']) add(`${n.toLowerCase()}@dm.sa`, n);
    const r = await draw(nav());
    const names = texts(r);
    const list = ['Zed Admin', 'You', 'Ali', 'bader', 'Carla', 'Huda', 'Nour', 'Omar', 'Sami'];
    expect(names.filter(t => list.includes(t))).toEqual(list);
    const search = r.root.findAll(n => n.type === TextInput && n.props.accessibilityLabel === 'Search members')[0];
    expect(search).toBeTruthy();
    await act(async () => search.props.onChangeText('ca'));
    expect(texts(r).filter(t => list.includes(t))).toEqual(['Carla']);
    await act(async () => search.props.onChangeText('xyz'));
    expect(texts(r)).toContain('No members match "xyz"');
  });

  it('no search field for a small group', async () => {
    mockConvs.set('g1', group());
    add(ME, 'Me Myself');
    add('ali@dm.sa', 'Ali');
    const r = await draw(nav());
    expect(r.root.findAll(n => n.type === TextInput && n.props.accessibilityLabel === 'Search members')).toHaveLength(0);
  });

  it('a member taps someone: their profile with Message and Call, not a chat at once, and no admin actions', async () => {
    mockConvs.set('g1', group());
    add(ME, 'Me Myself');
    add('ali@dm.sa', 'Ali Hassan');
    mockPeople.set('ali@dm.sa', {...mockPeople.get('ali@dm.sa'), designation: 'Driver', department: 'Fleet'});
    const navigation = nav();
    const r = await draw(navigation);
    await press(r, 'Ali Hassan');
    expect(mockMessenger.openDirect).not.toHaveBeenCalled();
    const shown = texts(r);
    expect(shown).toEqual(expect.arrayContaining(['Driver · Fleet', 'ali@dm.sa', 'Message Ali Hassan', 'Voice call', 'Video call']));
    expect(shown).not.toContain('Make group admin');
    expect(shown).not.toContain('Remove Ali Hassan');
    await pressRow(r, 'Voice call');
    expect(mockStart).toHaveBeenCalledWith('direct1', false);
    await press(r, 'Ali Hassan');
    await pressRow(r, 'Message Ali Hassan');
    expect(navigation.push).toHaveBeenCalledWith('Chat', {id: 'direct1'});
  });

  it('an admin gets the same profile plus make admin and remove', async () => {
    mockConvs.set('g1', group({role: 'admin'}));
    add(ME, 'Me Myself', 'admin');
    add('ali@dm.sa', 'Ali Hassan');
    const r = await draw(nav());
    await press(r, 'Ali Hassan');
    expect(texts(r)).toEqual(expect.arrayContaining(['Message Ali Hassan', 'Make group admin', 'Remove Ali Hassan']));
    await pressRow(r, 'Remove Ali Hassan');
    expect(mockMessenger.groupAction).toHaveBeenCalledWith('groups.remove', {conversationId: 'g1', user: 'ali@dm.sa'});
  });
});

describe('edit group info', () => {
  it('only admins (the default, also when the panel sends nothing): a member sees no pencil and no camera', async () => {
    mockConvs.set('g1', group());
    const r = await draw(nav());
    expect(byLabel(r, 'Edit group name')).toHaveLength(0);
    expect(byLabel(r, 'Edit description')).toHaveLength(0);
    expect(byLabel(r, 'Change group picture')).toHaveLength(0);
    expect(byLabel(r, 'Edit group info')).toHaveLength(0); // the setting is for admins
    expect(texts(r)).toContain("Only admins can edit this group's info");
  });

  it('all members (opened by an admin): a member gets the pencil and the camera', async () => {
    mockConvs.set('g1', group({onlyAdminsEdit: false}));
    const r = await draw(nav());
    expect(byLabel(r, 'Edit group name')).toHaveLength(1);
    expect(byLabel(r, 'Change group picture')).toHaveLength(1);
  });

  it('an admin sees only admins and the pencil, and opens it to all members', async () => {
    mockConvs.set('g1', group({role: 'admin', onlyAdminsEdit: true}));
    const r = await draw(nav());
    expect(byLabel(r, 'Edit group name')).toHaveLength(1);
    expect(texts(r).join('|')).toContain('Only admins');
    await press(r, 'Edit group info');
    await pressRow(r, 'All members');
    expect(mockMessenger.groupAction).toHaveBeenCalledWith('groups.update', {conversationId: 'g1', onlyAdminsEdit: false});
  });

  it('pencil, Save: saves only on Save; an error keeps the text; Cancel drops it', async () => {
    mockConvs.set('g1', group({onlyAdminsEdit: false}));
    const r = await draw(nav());
    await press(r, 'Edit group name');
    const field = () => r.root.findAll(n => n.type === TextInput && n.props.accessibilityLabel === 'Group name')[0];
    await act(async () => field().props.onChangeText('Sales KSA'));
    expect(mockMessenger.groupAction).not.toHaveBeenCalled();
    mockMessenger.groupAction.mockImplementationOnce(async () => {
      throw new Error("Only group admins can change this group's name, description and picture.");
    });
    await press(r, 'Save group name');
    expect(mockMessenger.groupAction).toHaveBeenCalledWith('groups.update', {conversationId: 'g1', title: 'Sales KSA'});
    expect(field().props.value).toBe('Sales KSA');
    expect(texts(r)).toContain("Only group admins can change this group's name, description and picture.");
    mockMessenger.groupAction.mockImplementationOnce(async () => ({}));
    await press(r, 'Save group name');
    expect(field()).toBeUndefined(); // saved: back to the name
    await press(r, 'Edit description');
    const desc = r.root.findAll(n => n.type === TextInput && n.props.accessibilityLabel === 'Description')[0];
    await act(async () => desc.props.onChangeText('Something else'));
    await press(r, 'Cancel editing description');
    expect(texts(r)).toContain('Targets');
    expect(mockMessenger.groupAction).toHaveBeenCalledTimes(2);
  });

  it('an empty name is not sent', async () => {
    mockConvs.set('g1', group({role: 'admin'}));
    const r = await draw(nav());
    await press(r, 'Edit group name');
    const field = r.root.findAll(n => n.type === TextInput && n.props.accessibilityLabel === 'Group name')[0];
    await act(async () => field.props.onChangeText('   '));
    await press(r, 'Save group name');
    expect(mockMessenger.groupAction).not.toHaveBeenCalled();
    expect(texts(r)).toContain("The group name can't be empty.");
  });
});

describe('mute', () => {
  it('offers 8 hours, 1 week and always; muted shows until when and unmutes', async () => {
    mockConvs.set('g1', group());
    const r = await draw(nav());
    await press(r, 'Mute notifications');
    expect(texts(r)).toEqual(expect.arrayContaining(['Mute for 8 hours', 'Mute for 1 week', 'Mute always']));
    const before = Date.now();
    await pressRow(r, 'Mute for 8 hours');
    const until = new Date((mockMessenger.settings.mock.calls[0] as any)[1].mutedUntil).getTime();
    expect(until - before).toBeGreaterThanOrEqual(8 * 3_600_000 - 1000);
    expect(until - before).toBeLessThan(8 * 3_600_000 + 5000);

    mockConvs.set('g1', group({mutedUntil: new Date(Date.now() + 100 * 365 * 86_400_000).toISOString()}));
    await redraw(r, nav());
    expect(texts(r)).toContain('Muted always');
    await press(r, 'Unmute notifications');
    expect(mockMessenger.settings).toHaveBeenLastCalledWith('g1', {mutedUntil: null});
  });
});
