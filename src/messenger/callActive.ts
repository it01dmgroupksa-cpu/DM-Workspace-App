// Whether a call is on screen (calls.tsx), for code that must not disturb one: the monthly
// sign-out waits until the call is over (session.tsx).
let active = false;
const listeners = new Set<() => void>();

export const callActive = () => active;

export function setCallActive(value: boolean) {
  if (value === active) return;
  active = value;
  listeners.forEach(l => l());
}

export function onCallActiveChange(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
