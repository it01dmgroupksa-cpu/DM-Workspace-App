import {describe, expect, it} from '@jest/globals';
import {
  canEditInfo,
  filterMembers,
  muteUntil,
  mutedLabel,
  onlyAdminsEdit,
  sortMembers,
  type Member,
} from '../src/messenger/groupInfo';

// Group info: who may edit it, members in order and found by search, and mute times.

const ME = 'me@dm.sa';
const people = new Map([
  [ME, {user: ME, name: 'Zaid Me'}],
  ['ahmed@dm.sa', {user: 'ahmed@dm.sa', name: 'أحمد علي', designation: 'Driver'}],
  ['bader@dm.sa', {user: 'bader@dm.sa', name: 'Bader Saleh', department: 'Finance'}],
  ['adel@dm.sa', {user: 'adel@dm.sa', name: 'adel Omar'}],
  ['carla@dm.sa', {user: 'carla@dm.sa', name: 'Carla Diaz', designation: 'Accountant'}],
  ['yousef@dm.sa', {user: 'yousef@dm.sa', name: 'Yousef Admin'}],
  ['amira@dm.sa', {user: 'amira@dm.sa', name: 'Amira Admin'}],
]);
const m = (user: string, role: Member['role'] = 'member'): Member => ({user, role});
const order = (list: Member[]) => list.map(x => people.get(x.user)?.name);

describe('member order', () => {
  it('admins first, then me ("You"), then everyone by name, ignoring case', () => {
    const list = [
      m('carla@dm.sa'),
      m('yousef@dm.sa', 'admin'),
      m(ME),
      m('bader@dm.sa'),
      m('amira@dm.sa', 'admin'),
      m('adel@dm.sa'),
    ];
    expect(order(sortMembers(list, ME, people))).toEqual([
      'Amira Admin',
      'Yousef Admin',
      'Zaid Me',
      'adel Omar',
      'Bader Saleh',
      'Carla Diaz',
    ]);
  });

  it('when I am an admin I come first among the admins', () => {
    const list = [m('amira@dm.sa', 'admin'), m('bader@dm.sa'), m(ME, 'admin')];
    expect(sortMembers(list, ME, people).map(x => x.user)).toEqual([
      ME,
      'amira@dm.sa',
      'bader@dm.sa',
    ]);
  });

  it('sorts Arabic names among Latin ones without failing, and leaves the input alone', () => {
    const list = [m('carla@dm.sa'), m('ahmed@dm.sa'), m('adel@dm.sa')];
    const sorted = sortMembers(list, ME, people);
    expect(sorted).toHaveLength(3);
    expect(new Set(sorted.map(x => x.user))).toEqual(new Set(list.map(x => x.user)));
    expect(list.map(x => x.user)).toEqual(['carla@dm.sa', 'ahmed@dm.sa', 'adel@dm.sa']);
    // Two Arabic names are compared by the collator, not by code points alone.
    const ar = new Map([
      ['x', {user: 'x', name: 'يوسف'}],
      ['y', {user: 'y', name: 'أحمد'}],
      ['z', {user: 'z', name: 'بدر'}],
    ]);
    expect(sortMembers([m('x'), m('y'), m('z')], ME, ar).map(x => x.user)).toEqual(['y', 'z', 'x']);
  });

  it('takes a lookup function too (the screen passes personOf)', () => {
    const sorted = sortMembers([m('carla@dm.sa'), m('bader@dm.sa')], ME, u => people.get(u));
    expect(sorted.map(x => x.user)).toEqual(['bader@dm.sa', 'carla@dm.sa']);
  });
});

describe('member search', () => {
  const all = [...people.keys()].map(u => m(u));
  const find = (q: string) => filterMembers(all, q, ME, people).map(x => x.user);

  it('an empty search keeps everyone', () => {
    expect(find('  ')).toHaveLength(all.length);
  });
  it('matches name, title, department and ERP user, ignoring case', () => {
    expect(find('carla')).toEqual(['carla@dm.sa']);
    expect(find('ACCOUNT')).toEqual(['carla@dm.sa']);
    expect(find('finance')).toEqual(['bader@dm.sa']);
    expect(find('yousef@')).toEqual(['yousef@dm.sa']);
    expect(find('admin')).toEqual(['yousef@dm.sa', 'amira@dm.sa']);
  });
  it('"you" finds me', () => {
    expect(find('you')).toEqual([ME, 'yousef@dm.sa']);
  });
  it('Arabic: a name typed without the hamza still matches', () => {
    expect(find('احمد')).toEqual(['ahmed@dm.sa']);
    expect(find('أحمد')).toEqual(['ahmed@dm.sa']);
  });
  it('nothing matches: an empty list', () => {
    expect(find('nobody here')).toEqual([]);
  });
});

describe('edit group info', () => {
  const g = (extra: object) =>
    ({id: 'g', kind: 'group', title: 'G', role: 'member', pinned: false, archived: false, unread: 0, memberCount: 3, createdAt: '', ...extra}) as any;
  it('only admins by default (and on an older panel that sends nothing); all members once an admin opened it', () => {
    expect(canEditInfo(g({}))).toBe(false);
    expect(canEditInfo(g({onlyAdminsEdit: true}))).toBe(false);
    expect(canEditInfo(g({role: 'admin'}))).toBe(true);
    expect(canEditInfo(g({onlyAdminsEdit: true, role: 'admin'}))).toBe(true);
    expect(canEditInfo(g({onlyAdminsEdit: false}))).toBe(true);
    expect(onlyAdminsEdit(g({}))).toBe(true);
    expect(onlyAdminsEdit(g({onlyAdminsEdit: false}))).toBe(false);
  });
  it('nobody edits a group they left, or a direct chat', () => {
    expect(canEditInfo(g({left: true, role: 'admin'}))).toBe(false);
    expect(canEditInfo(g({kind: 'direct'}))).toBe(false);
    expect(canEditInfo(undefined)).toBe(false);
  });
});

describe('mute', () => {
  const now = new Date(2026, 11, 5, 10, 0).getTime();
  it('8 hours, 1 week and always', () => {
    expect(muteUntil(8, now)).toBe(new Date(now + 8 * 3_600_000).toISOString());
    expect(muteUntil(168, now)).toBe(new Date(now + 7 * 86_400_000).toISOString());
    expect(new Date(muteUntil(-1, now)).getFullYear()).toBeGreaterThan(2120);
  });
  it('says until when', () => {
    const at = new Date(now);
    expect(mutedLabel(muteUntil(8, now), at)).toMatch(/^Muted until \d/);
    expect(mutedLabel(new Date(2026, 11, 6, 6, 30).toISOString(), at)).toMatch(/^Muted until tomorrow /);
    expect(mutedLabel(muteUntil(168, now), at)).toMatch(/^Muted until \D/);
    expect(mutedLabel(muteUntil(-1, now), at)).toBe('Muted always');
  });
  it('nothing when not muted or the mute has run out', () => {
    expect(mutedLabel(null)).toBe('');
    expect(mutedLabel(new Date(now - 1000).toISOString(), new Date(now))).toBe('');
  });
});
