import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {Keyboard, Platform} from 'react-native';
import renderer, {act} from 'react-test-renderer';
import {useKeyboardClosed} from '../src/messenger/keyboardClosed';

function Call({full}: {full: boolean}) {
  useKeyboardClosed(full);
  return null;
}

describe.each<['ios' | 'android', string]>([
  ['ios', 'keyboardWillShow'],
  ['android', 'keyboardDidShow'],
])('the keyboard during a call on %s', (os, event) => {
  const was = Platform.OS;
  let shown: Record<string, () => void>;
  const remove = jest.fn();
  let dismiss: any;
  beforeEach(() => {
    Platform.OS = os;
    shown = {};
    remove.mockClear();
    dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
    jest.spyOn(Keyboard, 'addListener').mockImplementation(((name: string, fn: () => void) => {
      shown[name] = fn;
      return {remove};
    }) as any);
  });
  afterEach(() => {
    Platform.OS = was;
    jest.restoreAllMocks();
  });

  it('closes when the call fills the screen, and again whenever it opens', () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(<Call full />);
    });
    expect(dismiss).toHaveBeenCalledTimes(1);
    act(() => shown[event]());
    expect(dismiss).toHaveBeenCalledTimes(2);
    act(() => tree.unmount());
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('is left alone while the call is minimized, so the chat can be typed in', () => {
    let tree!: renderer.ReactTestRenderer;
    act(() => {
      tree = renderer.create(<Call full={false} />);
    });
    expect(dismiss).not.toHaveBeenCalled();
    act(() => tree.update(<Call full />));
    expect(dismiss).toHaveBeenCalledTimes(1);
    act(() => tree.update(<Call full={false} />));
    expect(remove).toHaveBeenCalledTimes(1);
    act(() => tree.unmount());
  });
});
