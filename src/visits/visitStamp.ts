// Customer visit photo: the pure parts. What is stamped on the photo (time, coordinates,
// heading, address, altitude, as a GPS map camera does), the small map in the corner, the
// caption the manager reads in Messenger, and who sees the page. The screen is
// src/components/CustomerVisitScreen.tsx; the drawing happens in stampHtml.ts.

// Who sees "Customer Visit Photo" in the sidebar: every salesman, meaning ERP's Salesman role
// or an enabled Sales Person record (11 salesmen have only the record), plus these accounts.
export const VISIT_TESTERS = ['emarketing@royal-consultant.com']; // Nuzair
export const VISIT_ROLE = 'Salesman';

export function canSeeVisits(
  user?: string | null,
  roles?: string[] | null,
  isSalesPerson = false,
): boolean {
  const me = (user || '').trim().toLowerCase();
  if (me && VISIT_TESTERS.includes(me)) return true;
  return isSalesPerson || !!roles?.includes(VISIT_ROLE);
}

// 24.643684 -> N 24° 38' 37.264"
export function dms(value: number, axis: 'lat' | 'lng'): string {
  const hemi = axis === 'lat' ? (value < 0 ? 'S' : 'N') : value < 0 ? 'W' : 'E';
  let abs = Math.abs(value);
  let deg = Math.floor(abs);
  let minFloat = (abs - deg) * 60;
  let min = Math.floor(minFloat);
  let sec = Math.round((minFloat - min) * 60 * 1000) / 1000;
  if (sec >= 60) {
    sec = 0;
    min += 1;
  }
  if (min >= 60) {
    min = 0;
    deg += 1;
  }
  return `${hemi} ${deg}° ${min}' ${sec.toFixed(3).replace(/\.?0+$/, '')}"`;
}

export function coordsLine(lat: number, lng: number) {
  return `${dms(lat, 'lat')}, ${dms(lng, 'lng')}`;
}

const POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
// 65 -> "NE"; any number of turns either way.
export function cardinal(heading: number) {
  const h = ((heading % 360) + 360) % 360;
  return POINTS[Math.round(h / 45) % 8];
}
export function headingLine(heading?: number | null) {
  if (heading == null || !Number.isFinite(heading) || heading < 0) return '';
  const h = Math.round(((heading % 360) + 360) % 360) % 360;
  return `${h}° ${cardinal(h)}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// "9 Dec 2026 at 4:24:36 PM GMT+3", in the phone's own time zone.
export function stampTime(d: Date) {
  const h = d.getHours();
  const hh = h % 12 || 12;
  const pad = (n: number) => String(n).padStart(2, '0');
  const offset = -d.getTimezoneOffset();
  const oh = Math.trunc(Math.abs(offset) / 60);
  const om = Math.abs(offset) % 60;
  const zone = `GMT${offset < 0 ? '-' : '+'}${oh}${om ? ':' + pad(om) : ''}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()} at ${hh}:${pad(
    d.getMinutes(),
  )}:${pad(d.getSeconds())} ${h < 12 ? 'AM' : 'PM'} ${zone}`;
}

export function altitudeLine(altitude?: number | null) {
  if (altitude == null || !Number.isFinite(altitude)) return '';
  return `${altitude.toFixed(1)} m a.s.l.`;
}

export type Fix = {
  lat: number;
  lng: number;
  accuracy?: number | null;
  altitude?: number | null;
};

// The lines in the top right corner of the photo, top to bottom; empty ones are left out.
export function stampLines(fix: Fix, at: Date, heading?: number | null, address?: string) {
  return [
    stampTime(at),
    coordsLine(fix.lat, fix.lng),
    headingLine(heading),
    (address || '').trim(),
    altitudeLine(fix.altitude),
  ].filter(Boolean);
}

// The map in the corner: OpenStreetMap tiles around the point. Tile numbers and where each
// tile goes in a box of `size` map pixels centred on the point (3 x 3 tiles cover any box up
// to 512 px).
export const MAP_ZOOM = 15; // about 1.2 km across the stamped map
export const TILE = 256;
export type TilePlace = {x: number; y: number; z: number; left: number; top: number};
export function tileGrid(lat: number, lng: number, size = TILE, z = MAP_ZOOM): TilePlace[] {
  const n = 2 ** z;
  const la = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180;
  const fx = ((lng + 180) / 360) * n * TILE;
  const fy = ((1 - Math.log(Math.tan(la) + 1 / Math.cos(la)) / Math.PI) / 2) * n * TILE;
  const cx = Math.floor(fx / TILE);
  const cy = Math.floor(fy / TILE);
  const out: TilePlace[] = [];
  for (let dy = -1; dy <= 1; dy++)
    for (let dx = -1; dx <= 1; dx++) {
      const y = cy + dy;
      if (y < 0 || y >= n) continue;
      const x = (((cx + dx) % n) + n) % n;
      out.push({
        x,
        y,
        z,
        left: Math.round((cx + dx) * TILE - fx + size / 2),
        top: Math.round(y * TILE - fy + size / 2),
      });
    }
  return out;
}
export const tileUrl = (t: {x: number; y: number; z: number}) =>
  `https://tile.openstreetmap.org/${t.z}/${t.x}/${t.y}.png`;

// Distance in metres (to know when the map and address need fetching again).
export function metresBetween(a: {lat: number; lng: number}, b: {lat: number; lng: number}) {
  const r = 6371000;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(s));
}

// What the manager reads under the photo in Messenger.
// A new customer (not in ERP yet) says so, with the phone the salesman typed.
export function visitCaption(v: {
  customer: string;
  newCustomer?: boolean;
  phone?: string;
  salesman?: string;
  at: Date;
  address?: string;
  fix: Fix;
  note?: string;
}) {
  return [
    '📸 Customer visit',
    v.newCustomer ? `New customer (not in ERP): ${v.customer}` : `Customer: ${v.customer}`,
    v.newCustomer && (v.phone || '').trim() ? `Phone: ${v.phone!.trim()}` : '',
    v.salesman ? `Salesman: ${v.salesman}` : '',
    `Time: ${stampTime(v.at)}`,
    v.address ? `Place: ${v.address}` : '',
    `Location: ${v.fix.lat.toFixed(6)}, ${v.fix.lng.toFixed(6)}`,
    (v.note || '').trim() ? `Note: ${v.note!.trim()}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

// "Visit-Al Rajhi Co-20261209-162436.jpg": safe on every phone and in the panel.
export function visitFileName(customer: string, at: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stem = customer.replace(/[^\p{L}\p{N} _-]+/gu, '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'customer';
  return `Visit-${stem}-${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(
    at.getHours(),
  )}${pad(at.getMinutes())}${pad(at.getSeconds())}.jpg`;
}

// The manager the visit goes to: the Messenger person whose employee is the salesman's
// "reports to" in ERP.
export function managerFrom(
  reportsTo: string | null | undefined,
  people: Iterable<{user: string; employee?: string; name: string}>,
) {
  const want = (reportsTo || '').trim();
  if (!want) return null;
  for (const p of people) if ((p.employee || '').trim() === want) return {user: p.user, name: p.name};
  return null;
}

// ---- Collection visit photo (the same screen, kind="collection") ----
// Who sees "Collection Visit Photo" in the sidebar: the collection team (the SOA Manager's
// collectors in ERP: Awad, the team leader, and his three collectors), plus testers. The panel
// keeps the same list (lib/messenger/collection-visits.ts) and posts the photo to the groups.
export const COLLECTION_TEAM = [
  'awad@dmgroupksa.com',
  'collection.wp@dmgroupksa.com',
  'collection.02@dmgroupksa.com',
  'emad@dmgroupksa.com',
];
export function canSeeCollectionVisits(user?: string | null): boolean {
  const me = (user || '').trim().toLowerCase();
  return !!me && (COLLECTION_TEAM.includes(me) || VISIT_TESTERS.includes(me));
}
// What Awad and Ashfaq read under the photo in the collection groups.
export function collectionCaption(v: {
  customer: string;
  collector?: string;
  at: Date;
  address?: string;
  fix: Fix;
  note?: string;
  entry?: string;
}) {
  return [
    '💰 Collection visit',
    `Customer: ${v.customer}`,
    v.collector ? `Collector: ${v.collector}` : '',
    `Time: ${stampTime(v.at)}`,
    v.address ? `Place: ${v.address}` : '',
    `Location: ${v.fix.lat.toFixed(6)}, ${v.fix.lng.toFixed(6)}`,
    (v.note || '').trim() ? `Note: ${v.note!.trim()}` : '',
    v.entry ? `ERP: ${v.entry}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}
