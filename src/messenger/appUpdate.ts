import * as Updates from 'expo-updates';
import {UPDATE_NUMBER} from './release';

// The app update (EAS) this phone runs, sent with devices.register on every start, so
// the panel's App updates page shows who has the latest silent update.
type UpdatesLike = {
  updateId?: string | null;
  createdAt?: Date | null;
  runtimeVersion?: string | null;
};
export function updateInfo(u: UpdatesLike = Updates) {
  try {
    const info: {updateId?: string; updateAt?: string; runtime?: string} = {};
    if (u.updateId && /^[0-9a-fA-F-]{36}$/.test(u.updateId))
      info.updateId = u.updateId;
    if (u.createdAt instanceof Date && !isNaN(+u.createdAt))
      info.updateAt = u.createdAt.toISOString();
    if (u.runtimeVersion) info.runtime = String(u.runtimeVersion).slice(0, 40);
    return info;
  } catch {
    return {}; // the report is optional; registering must still work
  }
}

// The update's number (src/release.json), sent with devices.register next to its id. An older panel ignores it.
export const updateNumberInfo = (n: number | null = UPDATE_NUMBER): {updateNumber?: number} =>
  n != null ? {updateNumber: n} : {};
