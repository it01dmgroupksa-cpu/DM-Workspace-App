import release from '../release.json';

// The app update's number: src/release.json, raised by the release script for every published update. The app
// sends it with its phone registration, error reports and diagnostics, so the panel says "update 42" instead of
// an update id; the "update downloaded" popup says which update is waiting (from the update's manifest,
// app.config.js copies the number there).
const valid = (v: unknown): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1_000_000 ? v : null;

export const UPDATE_NUMBER: number | null = valid((release as {updateNumber?: unknown})?.updateNumber);

// The number a downloaded (not yet running) update carries in its manifest (extra.updateNumber, from
// app.config.js when it was published). null for updates published before that, and embedded builds.
export function manifestUpdateNumber(update: unknown): number | null {
  try {
    const manifest = (update as {manifest?: any} | null | undefined)?.manifest;
    return valid(manifest?.extra?.expoClient?.extra?.updateNumber ?? manifest?.extra?.updateNumber);
  } catch {
    return null;
  }
}
