import AsyncStorage from '@react-native-async-storage/async-storage';

// Automatic changes the person already answered (Not right, Yes, Work errand, OK), from the pill's
// card or from the notice's buttons. The panel's lastAuto keeps the same batch after an answer,
// so without this the card would ask again.
const SEEN_KEY = 'durar.status.autoSeen';
const SEEN_MAX = 20;
const seen = new Set<string>();
const listeners = new Set<() => void>();
let loaded: Promise<void> | null = null;

export function loadAutoSeen(): Promise<void> {
  return (loaded ||= AsyncStorage.getItem(SEEN_KEY)
    .then(raw => {
      const list = JSON.parse(raw || '[]');
      if (Array.isArray(list)) for (const id of list) seen.add(String(id));
    })
    .catch(() => {}));
}

export const autoSeen = (batchId: string) => seen.has(batchId);

export async function markAutoSeen(batchId: string): Promise<void> {
  // Read the saved list first, so this write never drops answers from an earlier start.
  await loadAutoSeen();
  seen.delete(batchId);
  seen.add(batchId);
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // One screen's listener failing doesn't stop the rest.
    }
  }
  await AsyncStorage.setItem(SEEN_KEY, JSON.stringify([...seen].slice(-SEEN_MAX))).catch(() => {});
}

export function onAutoSeen(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
