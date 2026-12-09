import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import {useLastingKind, type BarKind} from '../src/messenger/components/ConnectionBar';

// The bar only speaks up when a state lasts, as WhatsApp does: reopening the app passes
// through "connecting" for a moment and shows nothing.
let seen: BarKind = null;
function mount(kind: BarKind) {
  let r!: ReactTestRenderer;
  act(() => {
    r = create(<Probe kind={kind} />);
  });
  return r;
}
function Probe({kind}: {kind: BarKind}) {
  seen = useLastingKind(kind);
  return null;
}

describe('connection bar', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    seen = null;
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('stays hidden through a quick reconnect', () => {
    const r = mount('connecting');
    act(() => {
      jest.advanceTimersByTime(2_000);
    });
    expect(seen).toBeNull();
    act(() => r.update(<Probe kind={null} />));
    act(() => {
      jest.advanceTimersByTime(10_000);
    });
    expect(seen).toBeNull();
    r.unmount();
  });

  it('says "connecting" once it lasts 4 s', () => {
    const r = mount('connecting');
    act(() => {
      jest.advanceTimersByTime(3_900);
    });
    expect(seen).toBeNull();
    act(() => {
      jest.advanceTimersByTime(200);
    });
    expect(seen).toBe('connecting');
    act(() => r.update(<Probe kind={null} />));
    expect(seen).toBeNull();
    r.unmount();
  });

  it('says "offline" after 2 s, and stays up as it turns into connecting', () => {
    const r = mount('offline');
    act(() => {
      jest.advanceTimersByTime(2_100);
    });
    expect(seen).toBe('offline');
    act(() => r.update(<Probe kind="connecting" />));
    expect(seen).toBe('connecting');
    r.unmount();
  });
});
