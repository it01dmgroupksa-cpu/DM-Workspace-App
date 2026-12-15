import {beforeEach, describe, expect, it} from '@jest/globals';
import {createNativeCallGuard} from '../src/messenger/nativeCallGuard';

// Arshad's phone, 2026-12-15: a call was answered, the call screen lost it 3 s later, and
// Android's "Ongoing voice call" notification stayed. Its Hang up reached JavaScript, which
// saw no call on screen and ignored it (push.tsx only sent a decline for the ended call), so
// the notification and the system's call (Telecom) stayed until the app was reinstalled,
// and the next call he made was cut after a second. The guard remembers which call the
// phone's own call machinery holds, so a hang-up or the next start can always let it go.

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: async (k: string) => data.get(k) ?? null,
    setItem: async (k: string, v: string) => void data.set(k, v),
    removeItem: async (k: string) => void data.delete(k),
  };
}

describe('native call guard', () => {
  let storage: ReturnType<typeof memoryStorage>;
  let ended: string[];
  let guard: ReturnType<typeof createNativeCallGuard>;
  beforeEach(() => {
    storage = memoryStorage();
    ended = [];
    guard = createNativeCallGuard(storage, id => ended.push(id));
  });

  it('a Hang up with no call on screen ends the call the phone still holds', async () => {
    await guard.started('call-1'); // answered: ongoing-call service + Telecom
    // ...the call screen loses the call without releasing it...
    await guard.hangUpWithoutCall('call-1');
    expect(ended).toEqual(['call-1']);
    // and it is forgotten: a second tap does nothing more
    await guard.hangUpWithoutCall('call-1');
    expect(ended).toEqual(['call-1', 'call-1']);
  });

  it('a Hang up without an id ends the remembered call', async () => {
    await guard.started('call-1');
    await guard.hangUpWithoutCall(null);
    expect(ended).toEqual(['call-1']);
  });

  it('a Hang up without an id and nothing remembered does nothing', async () => {
    await guard.hangUpWithoutCall(null);
    expect(ended).toEqual([]);
  });

  it('after the JavaScript restarts, the call left behind is ended once', async () => {
    await guard.started('call-1');
    // The app's JavaScript starts again (reload, crash): a new guard on the same storage.
    const next = createNativeCallGuard(storage, id => ended.push(id));
    await next.reconcile(null);
    expect(ended).toEqual(['call-1']);
    await next.reconcile(null);
    expect(ended).toEqual(['call-1']);
  });

  it('the call actually on screen is never ended by reconcile', async () => {
    await guard.started('call-2');
    await guard.reconcile('call-2');
    expect(ended).toEqual([]);
  });

  it('a call released normally leaves nothing to clean up', async () => {
    await guard.started('call-1');
    await guard.released('call-1');
    await guard.reconcile(null);
    expect(ended).toEqual([]);
  });

  it('releasing an older call keeps the newer one remembered', async () => {
    await guard.started('call-1');
    await guard.started('call-2');
    await guard.released('call-1');
    await guard.reconcile(null);
    expect(ended).toEqual(['call-2']);
  });

  it('a broken storage never breaks a call', async () => {
    const broken = {
      getItem: async () => {
        throw new Error('disk');
      },
      setItem: async () => {
        throw new Error('disk');
      },
      removeItem: async () => {
        throw new Error('disk');
      },
    };
    const g = createNativeCallGuard(broken, id => ended.push(id));
    await g.started('call-1');
    await g.hangUpWithoutCall('call-1');
    await g.reconcile(null);
    expect(ended).toEqual(['call-1']);
  });
});
