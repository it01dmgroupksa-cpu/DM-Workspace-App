import {describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create} from 'react-test-renderer';
import {Text} from 'react-native';
import {ActionBar} from '../src/messenger/components/ActionBar';
import type {Conversation} from '../src/messenger/types';

jest.mock('../src/messenger/api', () => ({relay: jest.fn()}));

// The floating group action buttons: four buttons for every member, the logs icon for admins only, a line
// saying where I am, only the next step pressable, and Undo after a tap.
const BUTTONS: Conversation['buttons'] = [
  {id: 'check_in', label: 'Check in', labelAr: 'x', icon: 'in', tone: 'work'},
  {id: 'check_out', label: 'Check out', labelAr: 'x', icon: 'out', tone: 'work'},
  {id: 'prayer_out', label: 'Prayer out', labelAr: 'x', icon: 'prayer_out', tone: 'prayer'},
  {id: 'prayer_in', label: 'Prayer in', labelAr: 'x', icon: 'prayer_in', tone: 'prayer'},
];
const conv = (extra: Partial<Conversation> = {}) =>
  ({id: 'g1', kind: 'group', title: 'India Office', role: 'member', buttons: BUTTONS, lastTap: null, ...extra}) as Conversation;
// Icon fonts render their glyphs as Text (private-use characters): only the words count here.
const texts = (r: ReturnType<typeof create>) =>
  r.root
    .findAllByType(Text)
    .map(x => [].concat(x.props.children).join(''))
    .filter(x => x && !/^[\uE000-\uF8FF\u{F0000}-\u{10FFFD}]+$/u.test(x));
const noop = async () => {};
// A pressable element (Pressable may render as a host component in tests): the first with onPress that matches.
const pressable = (r: ReturnType<typeof create>, match: (x: any) => boolean) =>
  r.root.findAll(x => typeof x.props.onPress === 'function' && match(x))[0];
async function render(el: React.ReactElement) {
  let r!: ReturnType<typeof create>;
  await act(async () => {
    r = create(el);
  });
  return r;
}

describe('ActionBar', () => {
  it('members get the four buttons and no logs icon; admins get Logs; no buttons or left: nothing', async () => {
    let r = await render(<ActionBar conv={conv()} onTap={async () => ({id: 't', at: ''})} onUndo={noop} onLogs={() => {}} onError={() => {}} />);
    expect(texts(r)).toEqual(['In office', 'Check in', 'Check out', 'Prayer out', 'Prayer in']);
    r = await render(<ActionBar conv={conv({role: 'admin'})} onTap={async () => ({id: 't', at: ''})} onUndo={noop} onLogs={() => {}} onError={() => {}} />);
    expect(texts(r)).toContain('Logs');
    r = await render(<ActionBar conv={conv({buttons: null})} onTap={async () => ({id: 't', at: ''})} onUndo={noop} onLogs={() => {}} onError={() => {}} />);
    expect(r.toJSON()).toBeNull();
    r = await render(<ActionBar conv={conv({left: true})} onTap={async () => ({id: 't', at: ''})} onUndo={noop} onLogs={() => {}} onError={() => {}} />);
    expect(r.toJSON()).toBeNull();
  });

  it('Biometric shows only when the panel says so, beside the admin logs', async () => {
    const bar = (extra: Partial<Conversation>, onBiometric = () => {}) =>
      render(<ActionBar conv={conv(extra)} onTap={async () => ({id: 't', at: ''})} onUndo={noop} onLogs={() => {}} onBiometric={onBiometric} onError={() => {}} />);
    expect(texts(await bar({role: 'admin'}))).not.toContain('Biometric');
    expect(texts(await bar({role: 'member', biometric: true}))).not.toContain('Biometric');
    const open = jest.fn();
    const r = await bar({role: 'admin', biometric: true}, open);
    expect(texts(r).slice(-2)).toEqual(['Logs', 'Biometric']);
    await act(async () => pressable(r, x => x.props.accessibilityLabel === 'Biometric punches').props.onPress());
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('Log in / Break: starts "Not logged in" with only Log in pressable', async () => {
    const SHIFT: Conversation['buttons'] = [
      {id: 'log_in', label: 'Log in', labelAr: 'x', icon: 'log_in', tone: 'work'},
      {id: 'break_out', label: 'Break out', labelAr: 'x', icon: 'break_out', tone: 'break'},
      {id: 'break_in', label: 'Break in', labelAr: 'x', icon: 'break_in', tone: 'break'},
      {id: 'log_out', label: 'Log out', labelAr: 'x', icon: 'log_out', tone: 'work'},
    ];
    const r = await render(
      <ActionBar conv={conv({buttons: SHIFT, buttonRules: 'shift'})} onTap={async () => ({id: 't', at: ''})} onUndo={noop} onLogs={() => {}} onError={() => {}} />,
    );
    expect(texts(r)).toEqual(['Not logged in', 'Log in', 'Break out', 'Break in', 'Log out']);
    const disabled = r.root
      .findAll(x => typeof x.props.onPress === 'function' && x.props.accessibilityState?.disabled === true)
      .map(x => x.props.accessibilityLabel);
    expect([...new Set(disabled)]).toEqual(['Break out', 'Break in', 'Log out']);
  });

  it('says where I am and greys out the buttons that do not fit', async () => {
    const at = new Date();
    at.setHours(at.getHours() - 1, 2, 0, 0);
    const onTap = jest.fn(async () => ({id: 't', at: ''}));
    const r = await render(
      <ActionBar conv={conv({lastTap: {id: 'x', button: 'prayer_out', at: at.toISOString()}})} onTap={onTap} onUndo={noop} onLogs={() => {}} onError={() => {}} />,
    );
    expect(texts(r).some(x => /^At prayer since \d\d:02$/.test(x))).toBe(true);
    const disabled = r.root
      .findAll(x => typeof x.props.onPress === 'function' && x.props.accessibilityState?.disabled === true)
      .map(x => x.props.accessibilityLabel);
    expect([...new Set(disabled)]).toEqual(['Check in', 'Check out', 'Prayer out']);
    await act(async () => {
      pressable(r, x => x.props.accessibilityLabel === 'Check out').props.onPress();
    });
    expect(onTap).not.toHaveBeenCalled();
    // No tap yet: already in the office, so Check out and Prayer out work.
    const fresh = await render(<ActionBar conv={conv()} onTap={onTap} onUndo={noop} onLogs={() => {}} onError={() => {}} />);
    expect(texts(fresh)).toContain('In office');
    const off = fresh.root
      .findAll(x => typeof x.props.onPress === 'function' && x.props.accessibilityState?.disabled === true)
      .map(x => x.props.accessibilityLabel);
    expect([...new Set(off)]).toEqual(['Check in', 'Prayer in']);
  });

  it('a tap offers Undo, which undoes that tap', async () => {
    const at = new Date(Date.now() - 3600_000);
    const onTap = jest.fn(async () => ({id: 'tap-9', at: at.toISOString()}));
    const onUndo = jest.fn(noop);
    const r = await render(
      <ActionBar conv={conv({lastTap: {id: 'old', button: 'check_in', at: at.toISOString()}})} onTap={onTap} onUndo={onUndo} onLogs={() => {}} onError={() => {}} />,
    );
    await act(async () => {
      pressable(r, x => x.props.accessibilityLabel === 'Prayer out').props.onPress();
    });
    expect(onTap).toHaveBeenCalledWith('prayer_out');
    expect(texts(r).some(x => /^Prayer out at \d\d:\d\d$/.test(x))).toBe(true);
    const undo = pressable(r, x => x.findAllByType(Text).some((y: any) => y.props.children === 'Undo'));
    await act(async () => {
      undo.props.onPress();
    });
    expect(onUndo).toHaveBeenCalledWith('tap-9', {id: 'old', button: 'check_in', at: at.toISOString()});
    expect(texts(r).some(x => x.includes('Undo'))).toBe(false);
    await act(async () => r.unmount());
  });
});
