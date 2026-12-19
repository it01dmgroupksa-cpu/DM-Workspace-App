import {Platform} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Device from 'expo-device';
import {t, type StringKey} from './i18n';

// Some Android phones stop apps in the background on top of Android's own battery rules: their
// own "autostart", "battery saver" and "sleeping apps" settings. A stopped app gets no pushes
// until it is opened again, so messages and calls arrive late or not at all. No app can read
// those settings, so the guide (BatteryGuideScreen) shows the steps for the phone's brand and
// asks the person to say when they are done. The call check counts it like its other items
// (callCheck.ts brandCheck): the same popup, at most twice, a day apart.

export type Brand = 'xiaomi' | 'samsung' | 'oppo' | 'realme' | 'oneplus' | 'vivo' | 'huawei' | 'honor';

// The brand family from Android's Build.MANUFACTURER and Build.BRAND (expo-device). Sub-brands
// share their maker's settings: Redmi and POCO are Xiaomi's, iQOO is vivo's.
export function brandOf(manufacturer?: string | null, brand?: string | null): Brand | null {
  const names = `${manufacturer || ''} ${brand || ''}`.toLowerCase();
  if (/\b(xiaomi|redmi|poco)\b/.test(names)) return 'xiaomi';
  if (/\bsamsung\b/.test(names)) return 'samsung';
  if (/\boneplus\b/.test(names)) return 'oneplus';
  if (/\brealme\b/.test(names)) return 'realme';
  if (/\boppo\b/.test(names)) return 'oppo';
  if (/\b(vivo|iqoo)\b/.test(names)) return 'vivo';
  if (/\bhonor\b/.test(names)) return 'honor';
  if (/\bhuawei\b/.test(names)) return 'huawei';
  return null;
}

// The name people know their phone by: the phone's own brand when it is a sub-brand.
const LABELS: Record<Brand, string> = {
  xiaomi: 'Xiaomi',
  samsung: 'Samsung',
  oppo: 'OPPO',
  realme: 'realme',
  oneplus: 'OnePlus',
  vivo: 'vivo',
  huawei: 'Huawei',
  honor: 'HONOR',
};
export function brandLabel(brand: Brand, deviceBrand?: string | null) {
  const own = String(deviceBrand || '').toLowerCase();
  if (brand === 'xiaomi' && own === 'redmi') return 'Redmi';
  if (brand === 'xiaomi' && own === 'poco') return 'POCO';
  if (brand === 'vivo' && own === 'iqoo') return 'iQOO';
  return LABELS[brand];
}

// The steps for each brand, in the order to do them. The first opens from the guide's
// button (the app's page in the phone's settings) where the brand puts it there.
export const STEPS: Record<Brand, StringKey[]> = {
  xiaomi: ['bg.xiaomi.1', 'bg.xiaomi.2', 'bg.lock.hold'],
  samsung: ['bg.samsung.1', 'bg.samsung.2', 'bg.samsung.3'],
  oppo: ['bg.oppo.1', 'bg.oppo.2', 'bg.lock.menu'],
  realme: ['bg.oppo.1', 'bg.oppo.2', 'bg.lock.menu'],
  oneplus: ['bg.oneplus.1', 'bg.oppo.2', 'bg.lock.menu'],
  vivo: ['bg.vivo.1', 'bg.vivo.2', 'bg.lock.hold'],
  huawei: ['bg.huawei.1', 'bg.huawei.2', 'bg.lock.pull'],
  honor: ['bg.huawei.1', 'bg.huawei.2', 'bg.lock.pull'],
};

export type ThisPhone = {brand: Brand; label: string} | null;
// This phone's brand when it is one of those, on Android; null otherwise (iPhone, other brands).
export function thisPhone(os: string = Platform.OS, device: Pick<typeof Device, 'manufacturer' | 'brand'> = Device): ThisPhone {
  if (os !== 'android') return null;
  try {
    const brand = brandOf(device.manufacturer, device.brand);
    return brand ? {brand, label: brandLabel(brand, device.brand)} : null;
  } catch {
    return null;
  }
}

// "I've done this" in the guide, kept on the phone for that brand.
const DONE_KEY = 'messenger.batteryGuide';
type Done = {brand: Brand; at: number};
export async function guideDone(brand: Brand): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(DONE_KEY);
    const saved = raw ? (JSON.parse(raw) as Done) : null;
    return saved?.brand === brand;
  } catch {
    return false;
  }
}
export async function setGuideDone(brand: Brand, done: boolean, now = Date.now()) {
  if (done) await AsyncStorage.setItem(DONE_KEY, JSON.stringify({brand, at: now} satisfies Done)).catch(() => {});
  else await AsyncStorage.removeItem(DONE_KEY).catch(() => {});
}

// The guide's line in the call check: amber until the person says the steps are done (the
// phone can't tell), green after. Null on phones that don't need it.
export const BRAND_KEY = 'brand';
export async function brandCheck(phone: ThisPhone = thisPhone()) {
  if (!phone) return null;
  const done = await guideDone(phone.brand);
  return {
    key: BRAND_KEY,
    title: t('bg.check.title', {brand: phone.label}),
    level: done ? ('ok' as const) : ('warn' as const),
    detail: done ? t('bg.check.done') : t('bg.check.todo', {brand: phone.label}),
    fixLabel: t('bg.show.steps'),
  };
}
