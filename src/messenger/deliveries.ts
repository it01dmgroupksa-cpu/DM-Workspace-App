import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import * as Location from 'expo-location';
import {ERP_ORIGIN} from './config';
import {currentSession, erpCall} from './session';
import {logError} from './errorLog';

// Delivery note cards (the panel's lib/deliveries): Durar Assistant posts a WAREHOUSE card in the
// Dispatch group and, for a DM vehicle with a driver, a DRIVER card in the driver's transport group.
// Both follow the note in ERP. The buttons write to ERP as the person pressing them:
// - a trip step (Warehouse In / Out, Site In / Out) is a "Delivery Trip Log" row with the time it was
//   tapped and where. It is saved on this phone first and sent when there is a network, so a tap
//   with no signal is never lost; ERP refuses a resend of the same tap (client_id) as a repeat.
// - a photo (signed delivery note, delivered goods) is a "Delivery Note Proof" with the photo attached.
//   "Delivered photo" marks the delivery done.

export const STEPS = ['Warehouse In', 'Warehouse Out', 'Site In', 'Site Out'] as const;
export type Step = (typeof STEPS)[number];
export type ProofKind = 'Signed delivery note' | 'Delivered photo';
export type DeliveryState = 'Submitted' | 'On the way' | 'At site' | 'Delivered' | 'Cancelled';
export type DeliveryCardData = {
  doctype: 'Delivery Note';
  card: 'warehouse' | 'driver';
  name: string;
  state: DeliveryState;
  docstatus: number;
  modified: string;
  customer?: string | null;
  date?: string | null;
  warehouse?: string | null;
  deliveryBy?: string | null;
  vehicle?: string | null;
  driver?: {user?: string | null; name?: string | null} | null;
  salesOrders?: string[];
  salesperson?: string | null;
  totalWeight?: number | null;
  weightUom?: string | null;
  lines?: {code?: string | null; name?: string | null; qty: number; uom?: string | null; kg?: number | null}[];
  lineCount?: number | null;
  payment?: {mode?: string | null; terms?: string | null} | null;
  invoices?: {name: string; status?: string | null; submitted: boolean}[];
  site?: {
    project?: string | null;
    address?: string | null;
    contact?: string | null;
    mobile?: string | null;
    warehouseContact?: string | null;
    warehouseMobile?: string | null;
    maps?: string | null;
  } | null;
  trip?: {step: Step; at: string; lat?: number | null; lng?: number | null; by?: string | null}[];
  proofs?: {kind: ProofKind; at: string; by?: string | null; name: string}[];
  cancelled?: {by?: string | null; at?: string | null} | null;
};
export const isDeliveryCard = (a: unknown): a is DeliveryCardData =>
  !!a && typeof a === 'object' && (a as {doctype?: unknown}).doctype === 'Delivery Note' && !!(a as {card?: unknown}).card;

const pad = (n: number) => String(n).padStart(2, '0');
// ERP's Datetime: the phone's local time, as the visit photos send it.
export const erpTime = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
// "2026-12-15 09:58:12.123" -> "09:58" (today) or "14 Dec 09:58".
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function stamp(at: string, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(at || '');
  if (!m) return at || '';
  const today = now.getFullYear() === +m[1] && now.getMonth() + 1 === +m[2] && now.getDate() === +m[3];
  return today ? `${m[4]}:${m[5]}` : `${+m[3]} ${MONTHS[+m[2] - 1]} ${m[4]}:${m[5]}`;
}
export const kg = (n?: number | null) => (n ? `${Math.round(n).toLocaleString('en-US')} kg` : '');

// ---- Trip taps, saved on the phone until ERP has them ---------------------------------------------
export type QueuedTap = {
  clientId: string;
  deliveryNote: string;
  step: Step;
  at: string;
  lat?: number;
  lng?: number;
  accuracy?: number;
  tries: number;
};
const KEY = 'durar.deliveryTaps.v1';
let queue: QueuedTap[] | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach(fn => fn());
export function onTapsChange(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
async function load() {
  if (queue) return queue;
  try {
    const raw = await AsyncStorage.getItem(KEY);
    queue = raw ? (JSON.parse(raw) as QueuedTap[]) : [];
  } catch {
    queue = [];
  }
  return queue;
}
async function save() {
  await AsyncStorage.setItem(KEY, JSON.stringify(queue || [])).catch(() => {});
  changed();
}
export const waitingTaps = (deliveryNote: string) => (queue || []).filter(t => t.deliveryNote === deliveryNote);

// Where the phone is now: a fresh fix if one comes within 15 s (GPS works with no network), else the
// last known one, else none (the tap still counts; ERP just has no place for it).
async function where(): Promise<{lat: number; lng: number; accuracy?: number} | null> {
  try {
    const {status} = await Location.requestForegroundPermissionsAsync();
    if (status !== 'granted') return null;
    const fresh = await Promise.race([
      Location.getCurrentPositionAsync({accuracy: Location.Accuracy.High}),
      new Promise<null>(r => setTimeout(() => r(null), 15_000)),
    ]);
    const pos = fresh || (await Location.getLastKnownPositionAsync({maxAge: 10 * 60_000}));
    return pos ? {lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy ?? undefined} : null;
  } catch {
    return null;
  }
}

// The next step a driver may tap: the first not yet done (in ERP or waiting on this phone).
export function nextStep(done: Step[]): Step | null {
  return STEPS.find(s => !done.includes(s)) ?? null;
}

export async function tapStep(deliveryNote: string, step: Step) {
  const user = currentSession()?.user || 'phone';
  const at = new Date();
  const place = await where();
  const tap: QueuedTap = {
    clientId: `${deliveryNote}:${step}:${user}:${at.getTime()}`.slice(0, 140),
    deliveryNote,
    step,
    at: erpTime(at),
    ...(place || {}),
    tries: 0,
  };
  await load();
  queue = [...(queue || []), tap];
  await save();
  const sent = await flushTaps();
  return {place: !!place, sent: !waitingTaps(deliveryNote).some(t => t.clientId === tap.clientId) && sent.ok};
}

let flushing: Promise<{ok: boolean; refused: string[]}> | null = null;
export function flushTaps() {
  if (!flushing)
    flushing = sendAll().finally(() => {
      flushing = null;
    });
  return flushing;
}
async function sendAll() {
  await load();
  const sid = currentSession()?.sid;
  const refused: string[] = [];
  if (!sid || !(queue || []).length) return {ok: !(queue || []).length, refused};
  let offline = false;
  for (const tap of [...(queue || [])]) {
    try {
      await erpCall(
        'frappe.client.insert',
        {
          doc: {
            doctype: 'Delivery Trip Log',
            delivery_note: tap.deliveryNote,
            step: tap.step,
            recorded_at: tap.at,
            latitude: tap.lat,
            longitude: tap.lng,
            accuracy: tap.accuracy,
            client_id: tap.clientId,
          },
        },
        sid,
      );
      queue = (queue || []).filter(t => t.clientId !== tap.clientId);
    } catch (e: any) {
      const status = e?.status ?? 0;
      if (/Already recorded/i.test(e?.message || '')) {
        queue = (queue || []).filter(t => t.clientId !== tap.clientId);
      } else if (status === 0 || status === 401 || status >= 500) {
        // No network, signed out or ERP busy: keep it for the next try.
        offline = true;
        tap.tries++;
        break;
      } else {
        // ERP refused it (the note was cancelled, say): it would never go, so it goes.
        logError('erp', e, {what: 'delivery trip tap', deliveryNote: tap.deliveryNote, step: tap.step});
        refused.push(`${tap.step}: ${e?.message || 'refused'}`);
        queue = (queue || []).filter(t => t.clientId !== tap.clientId);
      }
    }
  }
  await save();
  return {ok: !offline, refused};
}

// Taps waiting on this phone go when the network comes back (and when a card opens).
let watching = false;
export function watchNetwork() {
  if (watching) return;
  watching = true;
  load().then(() => {
    if ((queue || []).length) flushTaps();
  });
  NetInfo.addEventListener(s => {
    if (s.isConnected && (queue || []).length) flushTaps();
  });
}

// ---- Photos ----------------------------------------------------------------------------------------
export async function uploadProof(deliveryNote: string, kind: ProofKind, base64: string) {
  const sid = currentSession()?.sid;
  if (!sid) throw new Error('Sign in to Messenger first.');
  const place = await where();
  const proof = (
    await erpCall(
      'frappe.client.insert',
      {doc: {doctype: 'Delivery Note Proof', delivery_note: deliveryNote, kind, latitude: place?.lat, longitude: place?.lng}},
      sid,
    )
  ).message as {name: string};
  const file = `${deliveryNote}-${kind === 'Delivered photo' ? 'delivered' : 'signed'}-${Date.now()}.jpg`;
  await erpCall(
    'frappe.client.attach_file',
    {filename: file, filedata: base64, doctype: 'Delivery Note Proof', docname: proof.name, docfield: 'image', is_private: 1, decode_base64: 1},
    sid,
    180_000,
  );
  return proof.name;
}

// ---- PDFs ------------------------------------------------------------------------------------------
const withSid = (url: string) => {
  const sid = currentSession()?.sid;
  return sid ? `${url}&sid=${encodeURIComponent(sid)}` : url;
};
// The delivery note's own print (DM-Delivery note: no prices), or an invoice's default print.
export const deliveryPdfUrl = (name: string) =>
  withSid(
    `${ERP_ORIGIN}/api/method/frappe.utils.print_format.download_pdf?doctype=Delivery%20Note&name=${encodeURIComponent(name)}&format=${encodeURIComponent('DM-Delivery note')}&no_letterhead=0`,
  );
export const invoicePdfUrl = (name: string) =>
  withSid(`${ERP_ORIGIN}/api/method/frappe.utils.print_format.download_pdf?doctype=Sales%20Invoice&name=${encodeURIComponent(name)}&no_letterhead=0`);

// ---- What the card says ----------------------------------------------------------------------------
export function invoiceLine(a: DeliveryCardData): {text: string; warn: boolean} | null {
  const inv = (a.invoices || []).find(i => i.submitted) || (a.invoices || [])[0];
  if (inv) return {text: `Invoice ${inv.name} · ${inv.status || (inv.submitted ? 'Submitted' : 'Draft')}`, warn: !inv.submitted};
  if ((a.payment?.mode || '').toLowerCase() === 'cash') return {text: 'Cash: invoice not made yet. Collect the invoice before the goods leave.', warn: true};
  return null;
}
export const proofOf = (a: DeliveryCardData, kind: ProofKind) => [...(a.proofs || [])].reverse().find(p => p.kind === kind);
export const tel = (n?: string | null) => (n ? `tel:${n.replace(/[^\d+]/g, '')}` : '');
export const safeMaps = (u?: string | null) => (u && /^https?:\/\//i.test(u.trim()) ? u.trim() : '');
