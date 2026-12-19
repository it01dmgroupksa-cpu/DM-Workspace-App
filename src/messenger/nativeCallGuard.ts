// The phone's own call machinery (Android's ongoing-call service and Telecom, iPhone's
// CallKit) outlives the call screen: if the JavaScript loses a call without releasing it
// (it restarted, or a path skipped release), "Ongoing voice call" stays in the
// notifications, its Hang up finds no call on screen, and the stale system call cuts the
// next call short (a staff phone, 2026-12-15). The guard remembers, on disk, which call the
// machinery holds, so a Hang up with no call on screen, or the next start of the app, can
// always let it go.

type Storage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

const KEY = 'dm.call.native';

export function createNativeCallGuard(storage: Storage, end: (callId: string) => void) {
  // Kept in memory too, so a broken disk never stops a Hang up from working.
  let held: string | null = null;
  const read = async () => {
    try {
      return (await storage.getItem(KEY)) ?? held;
    } catch {
      return held;
    }
  };
  const forget = async () => {
    held = null;
    try {
      await storage.removeItem(KEY);
    } catch {
      /* the memory copy is gone; the next start finds nothing worse than a no-op */
    }
  };
  const endSafely = (id: string) => {
    try {
      end(id);
    } catch {
      /* a missing phone feature must never break the app */
    }
  };

  return {
    // The call screen handed this call to the phone's machinery.
    async started(callId: string) {
      held = callId;
      try {
        await storage.setItem(KEY, callId);
      } catch {
        /* still held in memory */
      }
    },
    // The call screen released this call itself (nativeCalls.ended already ran).
    async released(callId: string) {
      if ((await read()) === callId) await forget();
    },
    // Hang up from the notification, a headset, a car or a watch, with no call on screen:
    // end that call in the machinery, or the one it still holds when the tap names none.
    async hangUpWithoutCall(callId: string | null) {
      const id = callId || (await read());
      if (!id) return;
      endSafely(id);
      if ((await read()) === id) await forget();
    },
    // The app's JavaScript (re)started: a call held from before, that isn't the call on
    // screen now, is over (its audio died with the old JavaScript).
    async reconcile(currentId: string | null) {
      const id = await read();
      if (!id || id === currentId) return;
      endSafely(id);
      await forget();
    },
  };
}
