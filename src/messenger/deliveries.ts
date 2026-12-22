import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import {AppState} from 'react-native';
import RNBlobUtil from 'react-native-blob-util';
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

// ---- Taps and photos, saved on the phone until ERP has them -----------------------------------------
// Nothing a driver or the warehouse does on a card is lost to a dead zone: each trip tap and each photo
// is written to this phone first (taps in AsyncStorage, photos as files) and sent in order whenever
// there is a network: at once, when the network comes back, when the app opens or comes to the front.
// A photo that reached ERP as a record but not yet as a file is only attached on the next try.
export type QueuedTap = {
  type?: 'tap';
  clientId: string;
  deliveryNote: string;
  step: Step;
  at: string;
  lat?: number;
  lng?: number;
  accuracy?: number;
  user?: string; // who did it: only they send it (absent: saved by an older app, see owner)
  tries: number;
};
export type QueuedPhoto = {
  type: 'photo';
  clientId: string;
  deliveryNote: string;
  kind: ProofKind;
  at: string;
  lat?: number;
  lng?: number;
  path: string;
  proof?: string;
  user?: string;
  tries: number;
};
type Job = QueuedTap | QueuedPhoto;
const KEY = 'durar.deliveryTaps.v1';
let queue: Job[] | null = null;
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
    queue = raw ? (JSON.parse(raw) as Job[]) : [];
  } catch {
    queue = [];
  }
  return queue;
}
async function save() {
  await AsyncStorage.setItem(KEY, JSON.stringify(queue || [])).catch(() => {});
  changed();
}
// A phone can change hands with work still waiting: a job is sent only while the person who did it is signed
// in, or ERP would record it as the next driver's. Older jobs carry the person inside their client id.
export const owner = (j: Pick<Job, 'user' | 'clientId'>) => {
  if (j.user) return j.user;
  const parts = j.clientId.split(':');
  return parts.length >= 4 ? parts.slice(2, -1).join(':') : 'phone';
};
const mine = (j: Job) => {
  const who = owner(j);
  return who === 'phone' || who === currentSession()?.user;
};
const isPhoto = (j: Job): j is QueuedPhoto => j.type === 'photo';
export const waitingTaps = (deliveryNote: string) =>
  (queue || []).filter((t): t is QueuedTap => !isPhoto(t) && t.deliveryNote === deliveryNote && mine(t));
export const waitingPhotos = (deliveryNote: string) =>
  (queue || []).filter((t): t is QueuedPhoto => isPhoto(t) && t.deliveryNote === deliveryNote && mine(t));
const drop = (clientId: string) => {
  queue = (queue || []).filter(t => t.clientId !== clientId);
};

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

async function enqueue(job: Job) {
  await load();
  queue = [...(queue || []), job];
  await save();
  const r = await flushTaps();
  return {sent: !(queue || []).some(t => t.clientId === job.clientId) && r.ok, refused: r.refused};
}

export async function tapStep(deliveryNote: string, step: Step) {
  const user = currentSession()?.user || 'phone';
  const at = new Date();
  const place = await where();
  const r = await enqueue({
    clientId: `${deliveryNote}:${step}:${user}:${at.getTime()}`.slice(0, 140),
    deliveryNote,
    step,
    at: erpTime(at),
    user,
    ...(place || {}),
    tries: 0,
  });
  return {place: !!place, ...r};
}

const PHOTO_DIR = `${RNBlobUtil.fs.dirs.DocumentDir}/delivery-photos`;
// The photo is kept as a file on this phone until ERP has it.
export async function uploadProof(deliveryNote: string, kind: ProofKind, base64: string) {
  const user = currentSession()?.user || 'phone';
  const at = new Date();
  const clientId = `${deliveryNote}:${kind === 'Delivered photo' ? 'delivered' : 'signed'}:${user}:${at.getTime()}`.slice(0, 140);
  await RNBlobUtil.fs.mkdir(PHOTO_DIR).catch(() => {});
  const path = `${PHOTO_DIR}/${at.getTime()}.jpg`;
  await RNBlobUtil.fs.writeFile(path, base64, 'base64');
  const place = await where();
  return enqueue({type: 'photo', clientId, deliveryNote, kind, at: erpTime(at), lat: place?.lat, lng: place?.lng, path, user, tries: 0});
}

let flushing: Promise<{ok: boolean; refused: string[]}> | null = null;
export function flushTaps() {
  if (!flushing)
    flushing = sendAll().finally(() => {
      flushing = null;
    });
  return flushing;
}

async function sendTap(tap: QueuedTap, sid: string) {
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
}
async function sendPhoto(job: QueuedPhoto, sid: string) {
  if (!job.proof) {
    const made = (
      await erpCall(
        'frappe.client.insert',
        {doc: {doctype: 'Delivery Note Proof', delivery_note: job.deliveryNote, kind: job.kind, taken_at: job.at, latitude: job.lat, longitude: job.lng}},
        sid,
      )
    ).message as {name: string};
    job.proof = made.name;
    await save(); // a retry now only attaches the file
  }
  const base64 = await RNBlobUtil.fs.readFile(job.path, 'base64');
  const file = `${job.deliveryNote}-${job.kind === 'Delivered photo' ? 'delivered' : 'signed'}-${job.at.replace(/\D/g, '')}.jpg`;
  await erpCall(
    'frappe.client.attach_file',
    {filename: file, filedata: base64, doctype: 'Delivery Note Proof', docname: job.proof, docfield: 'image', is_private: 1, decode_base64: 1},
    sid,
    180_000,
  );
}

async function sendAll() {
  await load();
  const sid = currentSession()?.sid;
  const refused: string[] = [];
  const waiting = (queue || []).filter(mine);
  if (!sid || !waiting.length) return {ok: !waiting.length, refused};
  let offline = false;
  // One at a time, in order, including what is added while this runs (a step tapped during a photo upload).
  const tried = new Set<string>();
  for (;;) {
    if (currentSession()?.sid !== sid) break; // signed out or changed hands meanwhile
    const job = (queue || []).find(j => mine(j) && !tried.has(j.clientId));
    if (!job) break;
    tried.add(job.clientId);
    try {
      if (isPhoto(job)) {
        const there = await RNBlobUtil.fs.exists(job.path).catch(() => false);
        if (!there) {
          logError('upload', 'Delivery photo file missing on the phone', {deliveryNote: job.deliveryNote, kind: job.kind});
          refused.push(`${job.kind}: the photo was no longer on this phone`);
          drop(job.clientId);
          continue;
        }
        await sendPhoto(job, sid);
        await RNBlobUtil.fs.unlink(job.path).catch(() => {});
      } else await sendTap(job, sid);
      drop(job.clientId);
    } catch (e: any) {
      const status = e?.status ?? 0;
      if (!isPhoto(job) && /Already recorded/i.test(e?.message || '')) {
        drop(job.clientId);
      } else if (status === 0 || status === 401 || status === 408 || status === 429 || status >= 500) {
        // No network, signed out or ERP busy: keep it (and everything after it) for the next try.
        offline = true;
        job.tries++;
        break;
      } else {
        // ERP refused it (the note was cancelled, say): it would never go, so it goes.
        logError(isPhoto(job) ? 'upload' : 'erp', e, {what: isPhoto(job) ? 'delivery photo' : 'delivery trip tap', deliveryNote: job.deliveryNote});
        refused.push(`${isPhoto(job) ? job.kind : job.step}: ${e?.message || 'refused'}`);
        if (isPhoto(job)) await RNBlobUtil.fs.unlink(job.path).catch(() => {});
        drop(job.clientId);
      }
    }
  }
  await save();
  return {ok: !offline, refused};
}

// Whatever waits on this phone goes when the network comes back, when the app opens and when it comes
// back to the front. Started once, at app start (DeliveryBridge in index.tsx) and by any card.
let watching = false;
export function watchNetwork() {
  if (watching) return;
  watching = true;
  const kick = () => {
    if ((queue || []).length) flushTaps();
  };
  load().then(kick);
  NetInfo.addEventListener(s => {
    if (s.isConnected) kick();
  });
  AppState.addEventListener('change', s => {
    if (s === 'active') kick();
  });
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

// ---- Assign a driver (warehouse card, DM vehicle with no driver yet) ---------------------------------
// The driver is set on the submitted delivery note in ERP as the person pressing (ERP checks they may
// change delivery notes); ERP then posts the driver card in that driver's transport group.
export type DriverOption = {name: string; fullName: string};
export const needsDriver = (a: DeliveryCardData) =>
  a.card === 'warehouse' && a.deliveryBy === 'DM Vehicle' && !a.driver?.name && a.state !== 'Cancelled' && a.docstatus === 1;
// Only drivers linked to an employee: the others have no Messenger account, so no group to post to.
export async function listDrivers(): Promise<DriverOption[]> {
  const r = await erpCall(
    'frappe.client.get_list',
    {doctype: 'Driver', fields: ['name', 'full_name'], filters: [['status', '=', 'Active'], ['employee', 'is', 'set']], order_by: 'full_name asc', limit_page_length: 500},
    currentSession()?.sid,
  );
  return ((r.message || []) as {name: string; full_name?: string}[]).map(d => ({name: d.name, fullName: d.full_name || d.name}));
}
export async function assignDriver(deliveryNote: string, driver: DriverOption) {
  await erpCall(
    'frappe.client.set_value',
    {doctype: 'Delivery Note', name: deliveryNote, fieldname: {driver: driver.name, driver_name: driver.fullName}},
    currentSession()?.sid,
  );
}

// ---- What the card says ----------------------------------------------------------------------------
// The invoice is on the card only when the customer pays at the warehouse (payment terms "Cash in
// Warehouse"); a credit note's card shows none. Changing the terms in ERP re-posts the card.
export const cashInWarehouse = (terms?: string | null) => /^\s*cash in warehouse\s*$/i.test(terms || '');
export function invoiceLine(a: DeliveryCardData): {text: string; warn: boolean} | null {
  if (!cashInWarehouse(a.payment?.terms)) return null;
  const inv = (a.invoices || []).find(i => i.submitted) || (a.invoices || [])[0];
  if (inv) return {text: `Invoice ${inv.name} · ${inv.status || (inv.submitted ? 'Submitted' : 'Draft')}`, warn: !inv.submitted};
  return {text: 'Cash in warehouse: invoice not made yet. Collect the invoice before the goods leave.', warn: true};
}
export const proofOf = (a: DeliveryCardData, kind: ProofKind) => [...(a.proofs || [])].reverse().find(p => p.kind === kind);
export const tel = (n?: string | null) => (n ? `tel:${n.replace(/[^\d+]/g, '')}` : '');
export const safeMaps = (u?: string | null) => (u && /^https?:\/\//i.test(u.trim()) ? u.trim() : '');
