import {Linking, NativeModules, Platform} from 'react-native';
import RNBlobUtil from 'react-native-blob-util';
import {t} from './i18n';

/* The Android in-app updater. The panel's App updates page publishes a new APK (built in
   Android Studio and sent in a Messenger chat); bootstrap tells every phone about the newest
   one (`androidApp`). This app then:
     - with the updater (versionCode 2+): downloads it in the background into the cache
       "updates" folder, checks its SHA-256, and asks "Update application". Update opens
       Android's installer (AppInstaller.kt), which asks once and replaces the app.
     - without it (the first builds, versionCode 1): asks the same, and Update opens the
       download link in the browser; the person opens the downloaded file to install.
   iPhones never see this (App Store / TestFlight only), and neither do Android phones that
   installed the Google Play build (versionCode 4+, `store`): Play updates those. */

export type AppOffer = {
  versionCode: number;
  versionName: string;
  notes: string;
  size: number;
  sha256: string;
  url: string;
  // The panel marked this release as required (calls need it): the prompt has no Later.
  required?: boolean;
};
export type Installed = {
  versionCode: number;
  versionName: string;
  updater: boolean;
  // Installed from Google Play: never offered an APK.
  store?: boolean;
};

type Native = {
  appVersion?(): Promise<{versionCode: number; versionName: string; store?: boolean}>;
  canInstallApps?(): Promise<boolean>;
  openInstallSettings?(): void;
  updateProblem?(path: string): Promise<string | null>;
  installUpdate?(path: string): Promise<boolean>;
};
const native = (): Native | null =>
  Platform.OS === 'android' ? NativeModules.DmCalls ?? null : null;

// Builds before the updater are all versionCode 1 ("1.0").
const FIRST: Installed = {versionCode: 1, versionName: '1.0', updater: false};

export async function installedApp(): Promise<Installed | null> {
  const n = native();
  if (Platform.OS !== 'android') return null;
  if (!n?.appVersion || !n.installUpdate) return FIRST;
  try {
    const v = await n.appVersion();
    const store = v.store === true;
    return {
      versionCode: Number(v.versionCode) || 1,
      versionName: v.versionName || '',
      updater: !store,
      ...(store ? {store} : {}),
    };
  } catch {
    return FIRST;
  }
}

// "1.1 (2)": what the panel's App updates page shows for this phone.
export const versionLabel = (v: Installed) => `${v.versionName || v.versionCode} (${v.versionCode})`;

export function isNewer(offer: AppOffer | null | undefined, installed: Installed | null): offer is AppOffer {
  return (
    !!offer &&
    !!installed &&
    !installed.store &&
    Number.isInteger(offer.versionCode) &&
    offer.versionCode > installed.versionCode &&
    /^[0-9a-f]{64}$/.test(offer.sha256) &&
    /^https:\/\//.test(offer.url)
  );
}

const folder = () => `${RNBlobUtil.fs.dirs.CacheDir}/updates`;
export const apkPath = (offer: AppOffer) => `${folder()}/durar-${offer.versionCode}.apk`;

let downloading: Promise<string> | null = null;

/* Download progress, for the "Update application" prompt: 100 MB on mobile data takes minutes,
   and with only a spinner people thought nothing was happening and tapped again. One download
   runs at a time (a second downloadUpdate joins it), so its progress is kept here and every
   watcher, including a prompt opened after the Wi-Fi download started, sees the latest step.
   null: no download under way. */
export type Progress = {received: number; total: number};
let current: Progress | null = null;
const watchers = new Set<(p: Progress | null) => void>();
const report = (p: Progress | null) => {
  current = p;
  for (const w of watchers) w(p);
};
export function watchDownload(fn: (p: Progress | null) => void): () => void {
  watchers.add(fn);
  if (current) fn(current);
  return () => {
    watchers.delete(fn);
  };
}
// "35%  ·  35 of 100 MB"
export function downloadProgress(p: Progress) {
  const percent = p.total > 0 ? Math.min(100, Math.floor((p.received / p.total) * 100)) : 0;
  const mb = (n: number) => Math.round(n / 1024 / 1024);
  return {...p, percent, gotMb: mb(p.received), totalMb: mb(p.total)};
}

// The verified APK's path. Reuses a finished download; drops older or broken ones.
export async function downloadUpdate(offer: AppOffer): Promise<string> {
  if (downloading) return downloading;
  downloading = (async () => {
    const fs = RNBlobUtil.fs;
    const path = apkPath(offer);
    if (!(await fs.isDir(folder()))) await fs.mkdir(folder());
    for (const name of await fs.ls(folder()))
      if (`${folder()}/${name}` !== path) await fs.unlink(`${folder()}/${name}`).catch(() => {});
    if ((await fs.exists(path)) && (await fs.hash(path, 'sha256')) === offer.sha256) return path;
    await fs.unlink(path).catch(() => {});
    report({received: 0, total: offer.size});
    const res = await RNBlobUtil.config({path, timeout: 30 * 60_000})
      .fetch('GET', offer.url)
      .progress({interval: 250}, (received, total) => {
        const t = Number(total);
        report({received: Number(received) || 0, total: t > 0 ? t : offer.size});
      });
    const status = res.info().status;
    if (status !== 200) {
      await fs.unlink(path).catch(() => {});
      throw new Error(t('update.download.failed', {status}));
    }
    if ((await fs.hash(path, 'sha256')) !== offer.sha256) {
      await fs.unlink(path).catch(() => {});
      throw new Error(t('update.damaged'));
    }
    return path;
  })();
  try {
    return await downloading;
  } finally {
    downloading = null;
    report(null);
  }
}

// After updating (or with nothing to offer): the old APK leaves the cache.
export async function clearDownloads() {
  try {
    if (await RNBlobUtil.fs.isDir(folder())) await RNBlobUtil.fs.unlink(folder());
  } catch {}
}

export type InstallResult = 'installer' | 'needs-permission' | 'browser' | {problem: string};

// The person tapped Update.
export async function installUpdate(offer: AppOffer, installed: Installed, path: string | null): Promise<InstallResult> {
  const n = native();
  if (!installed.updater || !n?.installUpdate || !path) {
    await Linking.openURL(offer.url);
    return 'browser';
  }
  if (n.canInstallApps && !(await n.canInstallApps())) {
    n.openInstallSettings?.();
    return 'needs-permission';
  }
  const problem = n.updateProblem ? await n.updateProblem(path) : null;
  if (problem) return {problem};
  await n.installUpdate(path);
  return 'installer';
}
