import React from 'react';
import {beforeEach, describe, expect, it, jest} from '@jest/globals';
import {Text} from 'react-native';
import renderer, {act} from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as shared from '../src/flags/flags';

// The panel's feature flags on the phone (src/flags/flags.ts): from Messenger's bootstrap, kept on the phone,
// tied to the person they came for, and the screen's own default when absent.
type Flags = typeof shared;
// The module as a new app start finds it (nothing in memory), over the same phone storage and React.
function freshStart(): Flags {
  let mod!: Flags;
  jest.isolateModules(() => {
    jest.doMock('@react-native-async-storage/async-storage', () => AsyncStorage);
    jest.doMock('react', () => React);
    mod = require('../src/flags/flags');
  });
  return mod;
}
let flags: Flags;
beforeEach(async () => {
  await AsyncStorage.clear();
  flags = freshStart();
});

describe('feature flags', () => {
  it("gives the bootstrap's value, else the default", () => {
    const {FLAG, flagValue, setFlags} = flags;
    expect(flagValue(FLAG.ceoCommandCentre, false)).toBe(false);
    expect(flagValue('app.new_thing', true)).toBe(true);
    setFlags('Boss@DM.sa ', {[FLAG.ceoCommandCentre]: true, 'app.new_thing': false, bad: 'yes'});
    expect(flagValue(FLAG.ceoCommandCentre, false)).toBe(true);
    expect(flagValue('app.new_thing', true)).toBe(false);
    // Not sent, or not a yes/no: the default.
    expect(flagValue('bad', false)).toBe(false);
    expect(flagValue(FLAG.collectionVisits, false)).toBe(false);
  });

  it("counts only for the person they came for (a shared phone, someone else's saved flags)", () => {
    const {flagValue, setFlags} = flags;
    setFlags('boss@dm.sa', {'app.ceo_command_centre': true});
    expect(flagValue('app.ceo_command_centre', false, ' BOSS@dm.sa')).toBe(true);
    expect(flagValue('app.ceo_command_centre', false, 'omar@dm.sa')).toBe(false);
    // The ERP user isn't known yet: not theirs either.
    expect(flagValue('app.ceo_command_centre', false, null)).toBe(false);
  });

  it('keeps the last flags when an older panel sends none', () => {
    const {flagValue, setFlags} = flags;
    setFlags('boss@dm.sa', {'app.ceo_command_centre': true});
    setFlags('boss@dm.sa', undefined);
    setFlags('boss@dm.sa', ['app.ceo_command_centre']);
    setFlags('', {'app.ceo_command_centre': false});
    expect(flagValue('app.ceo_command_centre', false)).toBe(true);
    // A newer answer replaces them whole: a deleted flag goes back to the default.
    setFlags('boss@dm.sa', {});
    expect(flagValue('app.ceo_command_centre', false)).toBe(false);
  });

  it('are on the phone at the next start, and leave it when the employee signs out', async () => {
    flags.setFlags('collector@dm.sa', {'app.collection_visits': true});
    await Promise.resolve();
    const next = freshStart();
    expect(next.flagValue('app.collection_visits', false)).toBe(false);
    await next.loadFlags();
    expect(next.flagValue('app.collection_visits', false, 'collector@dm.sa')).toBe(true);
    await next.clearFlags();
    expect(next.flagValue('app.collection_visits', false)).toBe(false);
    expect(await AsyncStorage.getItem('durar.flags')).toBeNull();
  });

  it("the bootstrap's answer wins over the saved copy read after it", async () => {
    await AsyncStorage.setItem('durar.flags', JSON.stringify({user: 'boss@dm.sa', flags: {'app.ceo_command_centre': true}}));
    flags.setFlags('boss@dm.sa', {'app.ceo_command_centre': false});
    await flags.loadFlags();
    expect(flags.flagValue('app.ceo_command_centre', true)).toBe(false);
  });

  it('a broken saved copy is ignored', async () => {
    await AsyncStorage.setItem('durar.flags', '{not json');
    await flags.loadFlags();
    expect(flags.flagValue('app.ceo_command_centre', false)).toBe(false);
  });

  it('useFlag re-renders when the flags arrive', async () => {
    // The module this file's React renders with.
    const {FLAG, clearFlags, setFlags, useFlag} = shared;
    await clearFlags();
    function Probe() {
      const on = useFlag(FLAG.ceoCommandCentre, false, 'boss@dm.sa');
      return <Text>{on ? 'on' : 'off'}</Text>;
    }
    let tree: renderer.ReactTestRenderer;
    await act(async () => {
      tree = renderer.create(<Probe />);
    });
    expect(tree!.root.findByType(Text).props.children).toBe('off');
    await act(async () => {
      setFlags('boss@dm.sa', {[FLAG.ceoCommandCentre]: true});
    });
    expect(tree!.root.findByType(Text).props.children).toBe('on');
    await act(async () => {
      tree!.unmount();
    });
  });
});
