import {Linking, Platform} from 'react-native';
import * as Location from 'expo-location';
import type {MessageLocation} from './types';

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
    ? `Accurate to ${(metres / 1000).toFixed(1).replace(/\.0$/, '')} km`
    : `Accurate to ${Math.round(metres)} m`;
}

// The links that open the place: Apple Maps on an iPhone, Google Maps (or the phone's chosen
// maps app) on Android; the web address is the fallback when no app takes the first one.
export function mapsUrls(l: MessageLocation, os: string = Platform.OS): string[] {
  const at = `${l.lat},${l.lng}`;
  const label = encodeURIComponent(l.address || 'Shared location');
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
  throw new Error('No maps app could open this location.');
}

// The phone's current position and its address. Throws a message fit to show: location
// permission refused, location services off, or no fix.
export type Fix = {location: MessageLocation; geocoded: boolean};
export async function currentFix(): Promise<Fix> {
  let status: string;
  try {
    ({status} = await Location.requestForegroundPermissionsAsync());
  } catch {
    throw new Error('Unable to request location permission. Please try again.');
  }
  if (status !== 'granted')
    throw new Error(
      'Location permission denied. Allow DM Workspace to use your location in Settings to share where you are.',
    );
  let position: Location.LocationObject;
  try {
    position = await Location.getCurrentPositionAsync({accuracy: Location.Accuracy.Balanced});
  } catch {
    const on = await Location.hasServicesEnabledAsync().catch(() => true);
    throw new Error(
      on
        ? 'Your location could not be found. Try again, ideally near a window or outdoors.'
        : 'Location services are off. Turn them on to share your location.',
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
  if (!location) throw new Error('Your location could not be found. Try again.');
  return {location, geocoded: !!location.address};
}
