import {Linking, Platform} from 'react-native';
import * as Location from 'expo-location';
import type {MessageLocation} from './types';
import {t} from './i18n';
import {appName} from '../appName';

// Sharing where I am, as WhatsApp's "Send your current location": one fix from the phone
// (balanced accuracy: quick, and good to tens of metres), the address the phone's own
// geocoder finds for it, and a card in the chat that opens the maps app. No map picture:
// the app has no map SDK and no static-map key. The panel stores the same fields
// (lib/messenger/store.ts checkedLocation).

export const ADDRESS_MAX = 300; // the panel's LOCATION_LIMITS.address

type Geocoded = Partial<
  Record<
    'name' | 'streetNumber' | 'street' | 'district' | 'city' | 'subregion' | 'region' | 'country' | 'formattedAddress',
    string | null
  >
>;

// One line from what the geocoder found: Android gives a full formattedAddress; iOS gives the
// parts (name is often the street address itself, or a place's name).
export function addressOf(found?: Geocoded | null): string {
  if (!found) return '';
  const formatted = (found.formattedAddress || '').trim();
  if (formatted) return tidy(formatted);
  const name = (found.name || '').trim();
  const street = [found.streetNumber, found.street].filter(Boolean).join(' ').trim();
  const parts: string[] = [];
  // iOS repeats itself: name "12 Olaya St" and street "Olaya St"; city and region both "Riyadh".
  const streetSaid = !!street && name.toLowerCase().includes((found.street || street).trim().toLowerCase());
  for (const part of [name, streetSaid ? '' : street, found.district, found.city || found.subregion, found.region, found.country]) {
    const p = (part || '').trim();
    if (p && !parts.some(x => x.toLowerCase() === p.toLowerCase())) parts.push(p);
  }
  return tidy(parts.join(', '));
}
const tidy = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, ADDRESS_MAX);

// What goes to the panel: finite coordinates rounded to 6 decimals (about 10 cm), whole metres,
// and an address only when there is one. null when the fix is unusable.
export function locationPayload(
  coords: {latitude: number; longitude: number; accuracy?: number | null},
  address?: string,
): MessageLocation | null {
  const {latitude: lat, longitude: lng} = coords;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const round = (n: number) => Math.round(n * 1e6) / 1e6;
  const out: MessageLocation = {lat: round(lat), lng: round(lng)};
  if (coords.accuracy != null && Number.isFinite(coords.accuracy) && coords.accuracy >= 0)
    out.accuracy = Math.min(100000, Math.round(coords.accuracy));
  const a = tidy(address || '');
  if (a) out.address = a;
  return out;
}

export const coordsText = (l: MessageLocation) => `${l.lat.toFixed(6)}, ${l.lng.toFixed(6)}`;

// "Accurate to 12 m", "Accurate to 1.2 km"; '' when the phone didn't say.
export function accuracyText(metres?: number | null) {
  if (metres == null || !Number.isFinite(metres) || metres <= 0) return '';
  return metres >= 1000
    ? t('loc.accurate.km', {n: (metres / 1000).toFixed(1).replace(/\.0$/, '')})
    : t('loc.accurate.m', {n: Math.round(metres)});
}

// The links that open the place: Apple Maps on an iPhone, Google Maps (or the phone's chosen
// maps app) on Android; the web address is the fallback when no app takes the first one.
export function mapsUrls(l: MessageLocation, os: string = Platform.OS): string[] {
  const at = `${l.lat},${l.lng}`;
  const label = encodeURIComponent(l.address || t('loc.shared'));
  if (os === 'ios')
    return [`maps://?q=${label}&ll=${at}`, `https://maps.apple.com/?q=${label}&ll=${at}`];
  return [`geo:${at}?q=${at}(${label})`, `https://maps.google.com/?q=${at}`];
}

export async function openInMaps(l: MessageLocation) {
  for (const url of mapsUrls(l)) {
    try {
      await Linking.openURL(url);
      return;
    } catch {
      /* no app for this link: try the next */
    }
  }
  throw new Error(t('loc.no.maps'));
}

// The phone's current position and its address. Throws a message fit to show: location
// permission refused, location services off, or no fix.
export type Fix = {location: MessageLocation; geocoded: boolean};
export async function currentFix(): Promise<Fix> {
  let status: string;
  try {
    ({status} = await Location.requestForegroundPermissionsAsync());
  } catch {
    throw new Error(t('loc.permission.failed'));
  }
  if (status !== 'granted')
    throw new Error(t('loc.permission.denied', {app: appName()}));
  let position: Location.LocationObject;
  try {
    position = await Location.getCurrentPositionAsync({accuracy: Location.Accuracy.Balanced});
  } catch {
    const on = await Location.hasServicesEnabledAsync().catch(() => true);
    throw new Error(
      on
        ? t('loc.not.found.window')
        : t('loc.services.off'),
    );
  }
  let address = '';
  try {
    const [found] = await Location.reverseGeocodeAsync({
      latitude: position.coords.latitude,
      longitude: position.coords.longitude,
    });
    address = addressOf(found as Geocoded);
  } catch {
    /* no address (offline, or no geocoder on this phone): the coordinates still go */
  }
  const location = locationPayload(position.coords, address);
  if (!location) throw new Error(t('loc.not.found.again'));
  return {location, geocoded: !!location.address};
}
