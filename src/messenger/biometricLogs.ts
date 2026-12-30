// The office's biometric machine, for the admins of its group: one Saudi day's punches, read live from Royal ERP
// by the panel (lib/messenger/biometric-logs.ts). Days and times are Saudi time, as on the ERP's own attendance
// pages, wherever this phone is.
import {relay} from './api';

export type Punch = {id: string; employee: string; name: string; direction: 'IN' | 'OUT'; at: string};
export type BiometricDay = {date: string; punches: Punch[]; lastPunch: string | null};

const SAUDI_MS = 3 * 3600_000;
export const saudiDate = (offset: number, now = new Date()) =>
  new Date(now.getTime() + SAUDI_MS + offset * 86400_000).toISOString().slice(0, 10);
export const saudiTime = (iso: string) => new Date(new Date(iso).getTime() + SAUDI_MS).toISOString().slice(11, 16);

// One row per person, in the order they first punched.
export function byPerson(punches: Punch[]) {
  const people = new Map<string, Punch[]>();
  for (const p of punches) people.set(p.employee, [...(people.get(p.employee) || []), p]);
  return [...people.values()].map(list => ({employee: list[0].employee, name: list[0].name, punches: list}));
}
// Tab-separated, so it pastes into Excel as a table.
export function punchesText(day: BiometricDay) {
  return [['Date', 'Time', 'ID', 'Person', 'Punch'], ...day.punches.map(p => [day.date, saudiTime(p.at), p.employee, p.name, p.direction])]
    .map(r => r.join('\t'))
    .join('\n');
}
export const loadBiometric = (conversationId: string, offset: number) =>
  relay<BiometricDay>('actions.biometric', {conversationId, date: saudiDate(offset)});
