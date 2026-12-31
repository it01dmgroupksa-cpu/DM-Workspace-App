import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import {AppState} from 'react-native';
import RNBlobUtil from 'react-native-blob-util';
import * as Location from 'expo-location';
import {ERP_ORIGIN} from './config';
import {relay} from './api';
import {currentSession, erpCall} from './session';
import {logError} from './errorLog';

// Delivery note cards (the panel's lib/deliveries): Durar Assistant posts a WAREHOUSE card in the
// Dispatch group and, for a DM vehicle with a driver, a DRIVER card in the driver's transport group.
// Both follow the note in ERP. The buttons write to ERP as the person pressing them:
// - a trip step (Warehouse In / Out, Site In / Out) is a "Delivery Trip Log" row with the time it was
//   tapped and where. It is saved on this phone first and sent when there is a network, so a tap
//   with no signal is never lost; ERP refuses a resend of the same tap (client_id) as a repeat.
// - a photo (signed delivery note, delivered goods) is a "Delivery Note Proof" with the photo attached.
//   "Delivered photo" marks the delivery done; the loaded and unloaded photos are only kept with the note.

export const STEPS = ['Warehouse In', 'Warehouse Out', 'Site In', 'Site Out'] as const;
export type Step = (typeof STEPS)[number];
// Every trip step is saved with its own photo (2026-12-30); a step recorded by an older app has none.
export type StepPhoto = `${Step} photo`;
export const stepPhoto = (step: Step): StepPhoto => `${step} photo`;
export type ProofKind = 'Signed delivery note' | 'Delivered photo' | 'Loaded photo' | 'Unloaded photo' | StepPhoto;
// A photo's short name, in its file name and its queue id.
const PROOF_SLUG: Record<ProofKind, string> = {'Signed delivery note': 'signed', 'Delivered photo': 'delivered', 'Loaded photo': 'loaded', 'Unloaded photo': 'unloaded',
  'Warehouse In photo': 'warehouse-in', 'Warehouse Out photo': 'warehouse-out', 'Site In photo': 'site-in', 'Site Out photo': 'site-out'};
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

// A Material Transfer card (components/TransferCard.tsx): one per transfer in each store's Dispatch group.
export type TransferCardData = {
  doctype: 'Stock Entry';
  name: string;
  state: 'Submitted' | 'Cancelled';
  date?: string | null;
  from?: string[];
  to?: string[];
  vehicleType?: string | null;
  vehicle?: string | null;
  preparedBy?: string | null;
  remarks?: string | null;
  totalWeight?: number | null;
  lines?: {code?: string | null; name?: string | null; qty: number; uom?: string | null; kg?: number | null; from?: string | null; to?: string | null}[];
  lineCount?: number | null;
  cancelled?: {by?: string | null; at?: string | null} | null;
};
export const isTransferCard = (a: unknown): a is TransferCardData =>
  !!a && typeof a === 'object' && (a as {doctype?: unknown}).doctype === 'Stock Entry' && !!(a as {state?: unknown}).state;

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
const isPhoto = (j: Job): j is QueuedPhoto => j.type === 'photo';
export const waitingTaps = (deliveryNote: string) =>
  (queue || []).filter((t): t is QueuedTap => !isPhoto(t) && t.deliveryNote === deliveryNote);
export const waitingPhotos = (deliveryNote: string) =>
  (queue || []).filter((t): t is QueuedPhoto => isPhoto(t) && t.deliveryNote === deliveryNote);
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

// Jobs given together are kept together: one write puts them all on the phone.
async function enqueue(...jobs: Job[]) {
  await load();
  queue = [...(queue || []), ...jobs];
  await save();
  const r = await flushTaps();
  return {sent: !(queue || []).some(t => jobs.some(j => j.clientId === t.clientId)) && r.ok, refused: r.refused};
}

export async function tapStep(deliveryNote: string, step: Step, base64: string) {
  if (!base64) throw new Error('Take a photo to record this step.');
  const user = currentSession()?.user || 'phone';
  const at = new Date();
  const path = await keepPhoto(at, base64);
  const place = await where();
  const kind = stepPhoto(step);
  const tap: QueuedTap = {
    clientId: `${deliveryNote}:${step}:${user}:${at.getTime()}`.slice(0, 140),
    deliveryNote,
    step,
    at: erpTime(at),
    ...(place || {}),
    tries: 0,
  };
  const r = await enqueue(tap, {type: 'photo', clientId: photoId(deliveryNote, kind, user, at), deliveryNote, kind, at: erpTime(at), lat: place?.lat, lng: place?.lng, path, tries: 0});
  return {place: !!place, ...r};
}

const PHOTO_DIR = `${RNBlobUtil.fs.dirs.DocumentDir}/delivery-photos`;
// The photo is kept as a file on this phone until ERP has it.
const photoId = (deliveryNote: string, kind: ProofKind, user: string, at: Date) => `${deliveryNote}:${PROOF_SLUG[kind]}:${user}:${at.getTime()}`.slice(0, 140);
async function keepPhoto(at: Date, base64: string) {
  await RNBlobUtil.fs.mkdir(PHOTO_DIR).catch(() => {}); // already there
  const path = `${PHOTO_DIR}/${at.getTime()}.jpg`;
  await RNBlobUtil.fs.writeFile(path, base64, 'base64');
  return path;
}
export async function uploadProof(deliveryNote: string, kind: ProofKind, base64: string) {
  const user = currentSession()?.user || 'phone';
  const at = new Date();
  const clientId = photoId(deliveryNote, kind, user, at);
  const path = await keepPhoto(at, base64);
  const place = await where();
  return enqueue({type: 'photo', clientId, deliveryNote, kind, at: erpTime(at), lat: place?.lat, lng: place?.lng, path, tries: 0});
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
  const file = `${job.deliveryNote}-${PROOF_SLUG[job.kind]}-${job.at.replace(/\D/g, '')}.jpg`;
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
  if (!sid || !(queue || []).length) return {ok: !(queue || []).length, refused};
  let offline = false;
  for (const job of [...(queue || [])]) {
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
// The card's PDF, or one of its photos: the panel opens it for anyone in the group, since warehouse staff and
// drivers have no access to Delivery Notes in ERP. The link is this person's, for 10 minutes.
export const deliveryFileUrl = async (messageId: string, proof?: string) =>
  (await relay<{url: string}>('deliveries.file', proof ? {messageId, proof} : {messageId})).url;
export const invoicePdfUrl = (name: string) =>
  withSid(`${ERP_ORIGIN}/api/method/frappe.utils.print_format.download_pdf?doctype=Sales%20Invoice&name=${encodeURIComponent(name)}&no_letterhead=0`);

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
