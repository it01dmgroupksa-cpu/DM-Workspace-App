import {currentSession, erpCall} from './session';
import {t as say} from './i18n';
import {withStatus} from './errors';
import type {Lang} from '../twoFactor';

// Fleet Alerts cards. ERP's Vehicle Tracking job ("Fleet Alerts", fleet-alerts@) sends one card
// per run that found new alerts; the panel keeps it in the message's `approval` as a
// "Fleet Alert Batch". Each row's Reviewed / Excuse runs ERP's fleet_tracking API with
// Messenger's ERP session, so ERP checks the Fleet Monitor role. Which rows are already done
// comes from ERP when the card shows. Same card as ERP's /messenger (messenger.js, "fleet alerts").
export const FLEET_DOCTYPE = 'Fleet Alert Batch';

export type FleetAlert = {
  name: string;
  type: string;
  plate?: string | null;
  vehicle?: string | null;
  driver?: string | null;
  model?: string | null;
  phone?: string | null;
  minutes?: number | null;
  since?: string | null;
  day?: string | null;
  lat?: number | null;
  lng?: number | null;
  place?: string | null;
  placeType?: string | null;
  address?: string | null;
  details?: string | null;
};
export type FleetBatch = {doctype: typeof FLEET_DOCTYPE; at?: string | null; link?: string | null; alerts?: FleetAlert[] | null};
export type FleetState = {review_status: string; review_note?: string | null};
export type FleetReview = 'Reviewed' | 'Excused';

// Colour, English, Arabic: as on the web card.
const TYPES: Record<string, [string, string, string]> = {
  'Engine off': ['#6b7280', 'Engine off', 'المحرك متوقف'],
  Idle: ['#d97706', 'Idle, engine on', 'متوقف والمحرك يعمل'],
  'Out of duty': ['#7c3aed', 'Driving out of duty', 'قيادة خارج الدوام'],
  'Absent but driving': ['#dc2626', 'Absent but driving', 'غائب لكنه يقود'],
  'Before check-in': ['#db2777', 'Driving before check-in', 'قيادة قبل تسجيل الحضور'],
  'After check-out': ['#db2777', 'Driving after check-out', 'قيادة بعد تسجيل الانصراف'],
};
export const EXCUSE_MIN = 3; // ERP refuses a shorter reason

const T = {
  en: {
    title: 'Fleet Alerts',
    fresh: 'new',
    since: 'since',
    notSaved: 'Not a saved place',
    place: 'Place',
    noDriver: 'No driver assigned',
    call: 'Call driver',
    map: 'Map',
    reviewed: 'Reviewed',
    excuse: 'Excuse…',
    excused: 'Excused',
    excuseThis: 'Excuse',
    reasonPlaceholder: 'Reason (required)',
    reasonShort: 'Write a short reason to excuse this alert.',
    cancel: 'Cancel',
    open: 'Open all in Vehicle Tracking',
    notDone: 'Not done',
    tryAgain: 'Try again.',
    h: 'h',
    min: 'min',
  },
  ar: {
    title: 'تنبيهات الأسطول',
    fresh: 'جديد',
    since: 'منذ',
    notSaved: 'ليس مكاناً محفوظاً',
    place: 'مكان',
    noDriver: 'لا يوجد سائق',
    call: 'اتصل بالسائق',
    map: 'الخريطة',
    reviewed: 'تمت المراجعة',
    excuse: 'قبول عذر…',
    excused: 'تم قبول العذر',
    excuseThis: 'قبول العذر',
    reasonPlaceholder: 'السبب (مطلوب)',
    reasonShort: 'اكتب سبباً قصيراً لقبول عذر هذا التنبيه.',
    cancel: 'إلغاء',
    open: 'افتح الكل في تتبع المركبات',
    notDone: 'لم يتم',
    tryAgain: 'حاول مرة أخرى.',
    h: 'س',
    min: 'د',
  },
};
export const fleetText = (lang: Lang = 'en') => T[lang];

export const fleetAlerts = (b: Pick<FleetBatch, 'alerts'>): FleetAlert[] =>
  Array.isArray(b.alerts) ? b.alerts.filter(a => a && typeof a === 'object' && typeof a.name === 'string') : [];
// Only an https link to ERP opens; anything else is left out.
export const fleetLink = (b: Pick<FleetBatch, 'link'>) => (/^https:\/\//.test(String(b.link || '')) ? String(b.link) : '');
const hm = (s?: string | null) => String(s || '').slice(11, 16);
export const fleetTime = hm;

export function fleetDuration(minutes: number, lang: Lang = 'en') {
  const t = T[lang];
  const m = Math.round(minutes);
  return m >= 60 ? `${Math.floor(m / 60)} ${t.h}${m % 60 ? ` ${m % 60} ${t.min}` : ''}` : `${m} ${t.min}`;
}

// One row, as shown on the card.
export function fleetRow(a: FleetAlert, lang: Lang = 'en') {
  const t = T[lang];
  const meta = TYPES[a.type] || ['#2563eb', a.type, a.type];
  const when = [
    a.minutes && a.type !== 'Out of duty' ? fleetDuration(a.minutes, lang) : '',
    a.since ? `${t.since} ${hm(a.since)}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const phone = String(a.phone || '').replace(/[^0-9+]/g, '');
  const lat = a.lat == null ? NaN : Number(a.lat);
  const lng = a.lng == null ? NaN : Number(a.lng);
  return {
    colour: meta[0],
    label: lang === 'ar' ? meta[2] : meta[1],
    when,
    plate: a.plate || a.vehicle || '',
    driver: a.driver || t.noDriver,
    model: a.model || '',
    place: a.place ? `${a.placeType || t.place} · ${a.place}` : t.notSaved,
    home: !!a.place && a.placeType === 'Home',
    address: a.address || '',
    details: a.details || '',
    phone,
    at: Number.isFinite(lat) && Number.isFinite(lng) ? {lat, lng, address: a.address || a.place || undefined} : null,
  };
}

export const isDone = (s?: FleetState | null) => !!s?.review_status && s.review_status !== 'Open';
export function stateText(s: FleetState, lang: Lang = 'en') {
  const t = T[lang];
  const what = s.review_status === 'Excused' ? t.excused : t.reviewed;
  return s.review_note ? `${what}: ${s.review_note}` : what;
}

// ---- what ERP says about the rows: kept for the session, shared by every card ----
const states = new Map<string, FleetState>();
const asked = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
const changed = () => {
  version++;
  listeners.forEach(l => l());
};
export const fleetStateOf = (name: string) => states.get(name) || null;
export const fleetVersion = () => version;
export function onFleetChange(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function resetFleet() {
  states.clear();
  asked.clear();
  changed();
}

async function call<R = any>(method: string, body: Record<string, unknown>) {
  const sid = currentSession()?.sid;
  if (!sid) throw new Error(say('sign.in.to.messenger'));
  try {
    return (await erpCall<R>(method, body, sid)).message;
  } catch (error: any) {
    throw withStatus(error.message, error.status ?? 0);
  }
}

// Asks ERP once per row for rows not open any more. Quiet: someone without the Fleet Monitor
// role just sees the card without states (and a row asked once is not asked again).
export async function loadFleetStatus(names: string[]) {
  const missing = [...new Set(names)].filter(n => !asked.has(n) && !states.has(n)).slice(0, 200);
  if (!missing.length) return;
  missing.forEach(n => asked.add(n));
  try {
    const out = (await call<Record<string, FleetState>>('fleet_tracking', {action: 'status', names: JSON.stringify(missing)})) || {};
    let any = false;
    for (const [name, st] of Object.entries(out))
      if (st && typeof st.review_status === 'string') {
        states.set(name, {review_status: st.review_status, review_note: st.review_note || ''});
        any = true;
      }
    if (any) changed();
  } catch {
    /* no role, or offline: the rows stay as sent */
  }
}

// Reviewed, or Excused with a reason. ERP's refusal (no role, reason too short) reaches the
// person as ERP worded it.
export async function reviewFleet(name: string, status: FleetReview, note = '', lang: Lang = 'en') {
  const why = note.trim().slice(0, 500);
  if (status === 'Excused' && why.length < EXCUSE_MIN) throw new Error(T[lang].reasonShort);
  await call('fleet_tracking', {action: 'review', name, status, note: why});
  states.set(name, {review_status: status, review_note: why});
  changed();
}
