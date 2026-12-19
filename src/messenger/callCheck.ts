import {Platform} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import {getRecordingPermissionsAsync} from 'expo-audio';
import * as ImagePicker from 'expo-image-picker';
import {nativeCalls, type Diagnostics} from './nativeCalls';
import {thisDevice} from './device';
import {t} from './i18n';
import {BRAND_KEY, brandCheck} from './batteryGuide';

// The call check's list (DiagnosticsScreen) and the popup that sends people there when
// something they can switch on is off (askCallCheck).

export type Level = 'ok' | 'warn' | 'bad';
export type Check = {
  key: string;
  title: string;
  detail: string;
  level: Level;
  fixLabel?: string;
};

export function checks(d: Diagnostics, registered: boolean): Check[] {
  const loud = d.ringVolumeMax ? d.ringVolume / d.ringVolumeMax : 1;
  return [
    {
      key: 'notifications',
      title: t('diag.notifications'),
      level: d.notifications ? 'ok' : 'bad',
      detail: d.notifications
        ? t('diag.allowed')
        : t('diag.notifications.off'),
      fixLabel: t('diag.turn.on'),
    },
    {
      key: 'callAlerts',
      title: t('diag.call.alerts'),
      level: d.callAlerts ? 'ok' : 'bad',
      detail: d.callAlerts
        ? t('diag.call.alerts.on')
        : t('diag.call.alerts.off'),
      fixLabel: t('diag.open.settings'),
    },
    {
      key: 'push',
      title: t('diag.registered.calls'),
      level: registered ? 'ok' : 'bad',
      detail: registered
        ? t('diag.registered.calls.on')
        : t('diag.not.registered'),
    },
    {
      key: 'ringer',
      title: t('diag.ring.mode'),
      level: d.ringer === 'normal' ? 'ok' : 'bad',
      detail:
        d.ringer === 'normal'
          ? t('diag.ring.normal')
          : d.ringer === 'vibrate'
          ? t('diag.ring.vibrate')
          : t('diag.ring.silent'),
      fixLabel: t('diag.switch.ring'),
    },
    {
      key: 'volume',
      title: t('diag.volume'),
      level:
        d.ringer !== 'normal' || loud === 0 ? 'bad' : loud < 0.5 ? 'warn' : 'ok',
      detail:
        t('diag.volume.level', {v: d.ringVolume, max: d.ringVolumeMax}) +
        (loud < 0.5 ? t('diag.volume.low') : ''),
      fixLabel: t('diag.turn.up'),
    },
    {
      key: 'dnd',
      title: t('diag.dnd'),
      level: d.dnd ? 'warn' : 'ok',
      detail: d.dnd ? t('diag.dnd.on') : t('diag.off'),
      fixLabel: t('diag.open.settings'),
    },
    {
      key: 'fullScreen',
      title: t('diag.full.screen'),
      level: d.fullScreen ? 'ok' : 'bad',
      detail: d.fullScreen
        ? t('diag.full.screen.on')
        : t('diag.full.screen.off'),
      fixLabel: t('diag.allow'),
    },
    {
      key: 'battery',
      title: t('diag.background'),
      level: d.battery ? 'ok' : 'bad',
      detail: d.battery
        ? t('diag.background.on')
        : d.batteryRestricted
        ? t('diag.background.restricted')
        : t('diag.background.off'),
      fixLabel: t('diag.allow'),
    },
    {
      key: 'microphone',
      title: t('diag.microphone'),
      level: d.microphone ? 'ok' : 'bad',
      detail: d.microphone
        ? t('diag.microphone.on')
        : t('diag.microphone.off'),
      fixLabel: t('diag.allow'),
    },
    {
      key: 'camera',
      title: t('diag.camera'),
      level: d.camera ? 'ok' : 'warn',
      detail: d.camera
        ? t('diag.camera.on')
        : t('diag.camera.off'),
      fixLabel: t('diag.allow'),
    },
  ];
}

// iPhone: ring mode, volume and Focus can't be read by an app, so only permissions
// and registration. Fixes ask first, then open the app's page in Settings.
export async function iosChecks(): Promise<Check[]> {
  const [notif, mic, cam] = await Promise.all([
    Notifications.getPermissionsAsync().catch(() => null),
    getRecordingPermissionsAsync().catch(() => null),
    ImagePicker.getCameraPermissionsAsync().catch(() => null),
  ]);
  const allowed = !!notif?.granted;
  const ios = notif?.ios;
  return [
    {
      key: 'notifications',
      title: t('diag.notifications'),
      level: allowed ? 'ok' : 'bad',
      detail: allowed
        ? t('diag.allowed')
        : t('diag.notifications.off.ios'),
      fixLabel: t('diag.turn.on'),
    },
    {
      key: 'alerts',
      title: t('diag.banners'),
      level: !allowed || ios?.allowsAlert !== false ? 'ok' : 'warn',
      detail:
        allowed && ios?.allowsAlert === false
          ? t('diag.banners.off')
          : t('diag.banners.on'),
      fixLabel: t('diag.open.settings'),
    },
    {
      key: 'sounds',
      title: t('diag.sounds'),
      level: !allowed || ios?.allowsSound !== false ? 'ok' : 'warn',
      detail:
        allowed && ios?.allowsSound === false
          ? t('diag.sounds.off')
          : t('diag.on'),
      fixLabel: t('diag.open.settings'),
    },
    {
      key: 'calls',
      title: t('diag.registered.calls'),
      level: thisDevice.has('voip') ? 'ok' : 'bad',
      detail: thisDevice.has('voip')
        ? t('diag.voip.on')
        : t('diag.not.registered.ios'),
    },
    {
      key: 'messages',
      title: t('diag.registered.messages'),
      level: thisDevice.has('expo') ? 'ok' : 'bad',
      detail: thisDevice.has('expo')
        ? t('diag.registered.messages.on')
        : t('diag.not.registered'),
    },
    {
      key: 'microphone',
      title: t('diag.microphone'),
      level: mic?.granted ? 'ok' : 'bad',
      detail: mic?.granted
        ? t('diag.microphone.on')
        : t('diag.microphone.off'),
      fixLabel: t('diag.allow'),
    },
    {
      key: 'camera',
      title: t('diag.camera'),
      level: cam?.granted ? 'ok' : 'warn',
      detail: cam?.granted
        ? t('diag.camera.on')
        : t('diag.camera.off'),
      fixLabel: t('diag.allow'),
    },
  ];
}

// The checks on this phone now; null where Android can't tell (a build without the call check).
// Android phones whose brand stops apps in the background also get the battery guide's line
// (batteryGuide.ts), on every build: it needs no native call check.
export async function currentChecks(): Promise<Check[] | null> {
  if (Platform.OS === 'ios') return iosChecks();
  const [d, brand] = await Promise.all([
    nativeCalls.diagnostics(),
    brandCheck().catch(() => null),
  ]);
  const list = d ? checks(d, thisDevice.tokens().length > 0) : null;
  if (!brand) return list;
  return [...(list ?? []), brand];
}

// ---- the popup ----
// Only what the person can switch on. Ring mode, volume and Do Not Disturb are their choice
// (a meeting); registration and the camera aren't theirs to fix. The brand's background
// settings (BRAND_KEY) can't be read, so their amber line counts until the guide is done.
export const PROMPT_KEYS = new Set(['notifications', 'callAlerts', 'fullScreen', 'battery', 'microphone', BRAND_KEY]);
export const needsPrompt = (c: Pick<Check, 'key' | 'level'>) =>
  PROMPT_KEYS.has(c.key) && (c.level === 'bad' || (c.key === BRAND_KEY && c.level === 'warn'));
// A phone can say something is off when it's on (some Android skins misreport): so at most
// MAX_PROMPTS popups, GAP_MS apart. Only something newly off starts the count again.
// The brand's background settings (BRAND_KEY) keep a count of their own (`brand`): the guide's
// line arriving (or asked about twice) never brings back, or holds back, the settings above, and
// a popup only lists what its count still allows.
export const MAX_PROMPTS = 2;
export const GAP_MS = 24 * 60 * 60 * 1000;
const PROMPT_KEY = 'messenger.callCheckPrompt';
type Count = {count: number; at: number};
type Asked = Count & {keys: string[]; brand?: Count};

// What to ask about now, and the record to keep if the popup is shown; null when not to ask.
export function nextPrompt(off: string[], asked: Asked | null, now: number): {keys: string[]; asked: Asked} | null {
  // The settings that can be switched on.
  const settings = off.filter(k => k !== BRAND_KEY);
  const known = new Set((asked?.keys ?? []).filter(k => k !== BRAND_KEY));
  const fresh = settings.some(k => !known.has(k));
  const count = fresh ? 0 : asked?.count ?? 0;
  const askSettings =
    settings.length > 0 && count < MAX_PROMPTS && (fresh || !asked || now - asked.at >= GAP_MS);
  // The brand's background settings, on their own count.
  const brand = asked?.brand;
  const askBrand =
    off.includes(BRAND_KEY) && (brand?.count ?? 0) < MAX_PROMPTS && (!brand || now - brand.at >= GAP_MS);
  if (!askSettings && !askBrand) return null;
  const next: Asked = askSettings
    ? {count: count + 1, at: now, keys: [...new Set([...known, ...settings])]}
    : {count: asked?.count ?? 0, at: asked?.at ?? 0, keys: [...known]};
  if (askBrand) next.brand = {count: (brand?.count ?? 0) + 1, at: now};
  else if (brand) next.brand = brand;
  return {keys: off.filter(k => (k === BRAND_KEY ? askBrand : askSettings)), asked: next};
}

let busy = false;
// Shows "Calls may not reach you" when something in the call check is off, within the limits
// above. `show` puts up the popup (given what is off: titles, and keys to choose the page)
// and resolves once it's answered or dismissed.
export async function askCallCheck(
  show: (titles: string[], keys: string[]) => Promise<void>,
  now = Date.now(),
): Promise<boolean> {
  if (busy) return false;
  busy = true;
  try {
    const list = await currentChecks().catch(() => null);
    if (!list) return false;
    const off = list.filter(needsPrompt);
    const raw = await AsyncStorage.getItem(PROMPT_KEY).catch(() => null);
    let asked: Asked | null = null;
    try {
      asked = raw ? (JSON.parse(raw) as Asked) : null;
    } catch {
      asked = null;
    }
    const next = nextPrompt(off.map(c => c.key), asked, now);
    if (!next) return false;
    await AsyncStorage.setItem(PROMPT_KEY, JSON.stringify(next.asked)).catch(() => {});
    // Only what its count still allows (not a setting already asked about twice).
    const ask = off.filter(c => next.keys.includes(c.key));
    await show(
      ask.map(c => c.title),
      ask.map(c => c.key),
    );
    return true;
  } finally {
    busy = false;
  }
}

