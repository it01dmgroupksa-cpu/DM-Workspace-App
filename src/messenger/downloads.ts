import {useSyncExternalStore} from 'react';
import {Alert, NativeModules, Platform, Share} from 'react-native';
import RNBlobUtil from 'react-native-blob-util';
import type {FileInfo} from './types';
import {t} from './i18n';
import {PANEL_ORIGIN} from './config';

// Saving and printing a chat's file inside the app, never through the browser.
// - Android: Save puts it in Downloads through the phone's Download Manager (with its
//   notification); Print/open hands the saved file to an app that opens it (a PDF viewer or
//   Photos, which print).
// - iPhone: both open the share sheet with the file, which has Save to Files and Print (the
//   file is kept for a few minutes, so doing both downloads it once).
// The download rule still applies: the panel refuses a file it doesn't allow, and the
// "&download=1" link is what its monitor counts as a download.

const SHARE_DIR = `${RNBlobUtil.fs.dirs.CacheDir}/open`;
export const safeName = (name: string) =>
  (name || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120) || 'file';
const downloadUrl = (url: string) => url + (url.includes('?') ? '&' : '?') + 'download=1';

function refused(file: FileInfo) {
  if (!file.url) throw new Error(t('file.not.ready'));
  if (file.canDownload === false) throw new Error(t('downloads.not.permitted'));
}

// Into the app's own cache, for the share sheet or another app. The last few files are
// kept for 10 minutes, so Save then Print (or opening it again) doesn't download it twice;
// after that it is fetched again, so the panel's download rule and count still apply.
const KEEP_FILES = 10;
const KEEP_MS = 10 * 60_000;
async function fetchToCache(file: FileInfo) {
  await RNBlobUtil.fs.mkdir(SHARE_DIR).catch(() => {});
  const key = safeName(file.id || `${file.name}-${file.size}`).slice(0, 60);
  const dir = `${SHARE_DIR}/${key}`;
  const path = `${dir}/${safeName(file.name)}`;
  const kept = await RNBlobUtil.fs.stat(path).catch(() => null);
  if (kept && Number(kept.size) > 0 && Date.now() - Number(kept.lastModified) < KEEP_MS)
    return path;
  await RNBlobUtil.fs.unlink(dir).catch(() => {});
  await RNBlobUtil.fs.mkdir(dir).catch(() => {});
  await prune();
  const res = await RNBlobUtil.config({path}).fetch('GET', downloadUrl(file.url!));
  const status = res.info().status;
  if (status !== 200) await RNBlobUtil.fs.unlink(dir).catch(() => {});
  if (status === 403) throw new Error(t('downloads.not.permitted'));
  if (status !== 200) throw new Error(t('download.failed'));
  return path;
}
// Old and extra cached files go (the oldest first).
async function prune() {
  try {
    const entries = await RNBlobUtil.fs.lstat(SHARE_DIR);
    const dirs = entries
      .filter(e => e.type === 'directory')
      .sort((a, b) => Number(b.lastModified) - Number(a.lastModified));
    const now = Date.now();
    for (const [i, e] of dirs.entries())
      if (i >= KEEP_FILES - 1 || now - Number(e.lastModified) > KEEP_MS)
        await RNBlobUtil.fs.unlink(e.path).catch(() => {});
    // Files left loose by older versions of the app.
    for (const e of entries)
      if (e.type === 'file') await RNBlobUtil.fs.unlink(e.path).catch(() => {});
  } catch {
    /* best effort */
  }
}

// Android: the phone's Download Manager saves it in Downloads. Returns where it went.
async function saveAndroid(file: FileInfo) {
  const path = `${RNBlobUtil.fs.dirs.LegacyDownloadDir}/${safeName(file.name)}`;
  const res = await RNBlobUtil.config({
    addAndroidDownloads: {
      useDownloadManager: true,
      notification: true,
      mediaScannable: true,
      title: file.name,
      description: t('download.description'),
      mime: file.mime || 'application/octet-stream',
      path,
    },
  }).fetch('GET', downloadUrl(file.url!));
  return res.path() || path;
}

async function shareSheet(path: string, file: FileInfo) {
  await Share.share({url: 'file://' + path, title: file.name});
}

/* One download per file at a time. The Download Manager takes minutes over a big file (an APK
   is 100 MB) and the chat showed nothing meanwhile, so people tapped again and got "app-1.apk",
   "app-2.apk"… A tap during a download now joins it, the bubble shows a spinner (isSaving /
   watchSaving), and a file saved already (this app run, still in Downloads) asks first. */
const fileKey = (file: FileInfo) => file.id || `${file.name}-${file.size}`;
const saving = new Map<string, Promise<void>>();
const saved = new Map<string, string>(); // file → where it went in Downloads
const savingWatchers = new Set<() => void>();
const savingChanged = () => savingWatchers.forEach(w => w());
export const isSaving = (file: FileInfo) => saving.has(fileKey(file));
export function watchSaving(fn: () => void): () => void {
  savingWatchers.add(fn);
  return () => {
    savingWatchers.delete(fn);
  };
}

// True while this file downloads (re-renders when that changes).
export const useSaving = (file: FileInfo) =>
  useSyncExternalStore(watchSaving, () => isSaving(file));

// "Save" / "Download". fresh: renews an expired link first (the bubble's freshFile); the file
// counts as downloading from the tap, so a tap while the link renews doesn't start another.
export function saveFile(file: FileInfo, fresh?: () => Promise<FileInfo>): Promise<void> {
  const key = fileKey(file);
  const running = saving.get(key);
  if (running) return running;
  const job = (async () => {
    const f = fresh ? await fresh() : file;
    refused(f);
    if (Platform.OS === 'ios') return shareSheet(await fetchToCache(f), f);
    const before = saved.get(key);
    if (before && (await RNBlobUtil.fs.exists(before).catch(() => false))) {
      Alert.alert(t('download.already'), f.name, [
        {text: t('cancel'), style: 'cancel'},
        {
          text: t('download.again'),
          onPress: () => {
            saved.delete(key);
            saveFile(f).catch(error => Alert.alert(t('download'), error.message));
          },
        },
        {text: t('open'), onPress: () => openWithApp(before, f).catch(() => {})},
      ]);
      return;
    }
    const path = await saveAndroid(f);
    saved.set(key, path);
    Alert.alert(t('download.saved'), f.name, [
      {text: t('ok'), style: 'cancel'},
      {text: t('open'), onPress: () => openWithApp(path, f).catch(() => {})},
    ]);
  })().finally(() => {
    saving.delete(key);
    savingChanged();
  });
  saving.set(key, job);
  savingChanged();
  return job;
}

// "Share" in the file viewer: the phone's share sheet with the file itself, so it can go to any app
// (WhatsApp, email, Drive...). iPhone: always. Android: from the app build with FileShare; an older
// install shows no Share button (canShareFiles). A chat file comes through the same "&download=1" link
// as Download, so the panel's download rule and count apply to sharing too.
// Android's shareFile (DmCallsModule.kt, FileShare), read here rather than through nativeCalls.ts,
// which loads CallKit and expo with it. Missing from apps built before 2026-12-14.
type NativeShare = (path: string, mime: string | null, title: string | null) => Promise<boolean>;
const nativeShare = (): NativeShare | null => {
  const n = Platform.OS === 'android' ? NativeModules.DmCalls : null;
  return typeof n?.shareFile === 'function' ? n.shareFile : null;
};
export const canShareFiles = () => Platform.OS === 'ios' || !!nativeShare();

export async function shareLocal(path: string, mime: string, name: string) {
  if (Platform.OS === 'ios') return void (await Share.share({url: 'file://' + path, title: name}));
  const share = nativeShare();
  if (!share) throw new Error(t('viewer.share.update'));
  await share(path, mime || null, name || null);
}

export async function shareFile(file: FileInfo) {
  refused(file);
  await shareLocal(await fetchToCache(file), file.mime || 'application/octet-stream', file.name);
}

// "Download" for a PDF already on the phone (an approval card's ERP PDF): Android copies it into
// Downloads (Android 10+ through MediaStore; older phones straight into the folder) and offers to
// open it; iPhone opens the share sheet, which has Save to Files.
export async function saveLocalPdf(path: string, name: string) {
  const fileName = safeName(/\.pdf$/i.test(name) ? name : `${name}.pdf`);
  if (Platform.OS === 'ios') return shareLocal(path, 'application/pdf', fileName);
  let saved = `${RNBlobUtil.fs.dirs.LegacyDownloadDir}/${fileName}`;
  if (Number(Platform.Version) >= 29) {
    saved = await RNBlobUtil.MediaCollection.copyToMediaStore(
      {name: fileName, parentFolder: '', mimeType: 'application/pdf'},
      'Download',
      path,
    );
  } else {
    await RNBlobUtil.fs.cp(path, saved);
    await RNBlobUtil.fs.scanFile([{path: saved, mime: 'application/pdf'}]).catch(() => {});
  }
  Alert.alert(t('download.saved'), fileName, [
    {text: t('ok'), style: 'cancel'},
    {
      text: t('open'),
      onPress: () =>
        RNBlobUtil.android.actionViewIntent(saved, 'application/pdf').catch(() => Alert.alert(t('download'), t('download.no.app'))),
    },
  ]);
}

// "Print": on iPhone the share sheet has Print; on Android the file opens in an app that prints.
export async function printFile(file: FileInfo) {
  refused(file);
  if (Platform.OS === 'ios') return shareSheet(await fetchToCache(file), file);
  return openWithApp(await saveAndroid(file), file);
}

// "Print" for a PDF already on the phone (a delivery or transfer card's): the same, without saving a copy.
export async function printLocalPdf(path: string, name: string) {
  if (Platform.OS === 'ios') return void (await Share.share({url: 'file://' + path, title: name}));
  await RNBlobUtil.android.actionViewIntent(path, 'application/pdf').catch(() => {
    throw new Error('No app on this phone can print a PDF. Install a PDF reader and try again.');
  });
}

async function openWithApp(path: string, file: FileInfo) {
  try {
    await RNBlobUtil.android.actionViewIntent(path, file.mime || 'application/octet-stream');
  } catch {
    throw new Error(t('download.no.app'));
  }
}

// ERP's PDF of a document, an approval card's PDF button, opens in Messenger's own PDF viewer, the one a PDF sent in a chat opens in (zoom, page by
// page, nothing downloaded to the phone's files). That viewer is a panel page that fetches a chat
// file; ERP's PDF needs the Messenger ERP session (in the link), which the panel doesn't have. So
// the app downloads the PDF and loads the panel's viewer page itself, with the panel as its base
// (the viewer's scripts and pdf.js still come from the panel), plus a script first in <head> that
// answers the viewer's file request with this PDF. Being in the page, it always runs before the
// viewer's module script; nothing is timed. Returns null when ERP sent no PDF or the panel's page
// didn't load.
export const ERP_PDF_VIEWER = `${PANEL_ORIGIN}/api/messenger/v1/files/erp-document/view`;
// Kept in the cache's share folder (Android lets other apps read it: the file viewer's Share, and
// WhatsApp on builds without it) while its viewer is open.
const DOC_DIR = `${RNBlobUtil.fs.dirs.CacheDir}/share/doc-pdf`;
export async function loadErpPdfViewer(
  url: string,
  name: string,
  lang: 'en' | 'ar',
): Promise<{html: string; baseUrl: string; path: string} | null> {
  await RNBlobUtil.fs.unlink(DOC_DIR).catch(() => {});
  await RNBlobUtil.fs.mkdir(DOC_DIR).catch(() => {});
  const path = `${DOC_DIR}/${safeName(name)}.pdf`;
  try {
    const [res, page] = await Promise.all([
      RNBlobUtil.config({path, timeout: 60_000}).fetch('GET', url),
      fetch(ERP_PDF_VIEWER, {cache: 'no-store'}).then(r => (r.ok ? r.text() : '')),
    ]);
    const info = res.info();
    const type = String(info.headers?.['Content-Type'] ?? info.headers?.['content-type'] ?? '');
    if (info.status !== 200 || !/pdf/i.test(type) || !page) return null;
    const html = pdfViewerHtml(page, await RNBlobUtil.fs.readFile(path, 'base64'));
    if (!html) throw new Error('not the viewer');
    // The PDF stays in the app's cache while its viewer is open, for Share and Download; the
    // next card's PDF (or closing the viewer, dropErpPdf) removes it.
    return {html, baseUrl: ERP_PDF_VIEWER + (lang === 'ar' ? '?lang=ar' : ''), path};
  } catch {
    RNBlobUtil.fs.unlink(DOC_DIR).catch(() => {});
    return null;
  }
}
export const dropErpPdf = () => RNBlobUtil.fs.unlink(DOC_DIR).catch(() => {});


// The viewer page with the PDF handed over: its fetch of a Messenger file answers with these bytes
// (no X-Durar-Can-Print header, so no Print button, as in any phone WebView). '' if the page isn't
// the viewer (no <head>) or the PDF isn't base64.
export function pdfViewerHtml(page: string, base64: string) {
  const data = base64.replace(/\s+/g, '');
  if (!data || !/^[A-Za-z0-9+/]+=*$/.test(data) || !/<head>/i.test(page)) return '';
  const shim =
    '<script>(function(){var d=' +
    JSON.stringify(data) +
    ',f=window.fetch;window.fetch=function(u){if(String(u&&u.url||u).indexOf("/api/messenger/v1/files/")!==-1){' +
    'var s=atob(d),a=new Uint8Array(s.length);for(var i=0;i<s.length;i++)a[i]=s.charCodeAt(i);' +
    'return Promise.resolve(new Response(a,{status:200,headers:{"Content-Type":"application/pdf"}}))}' +
    'return f.apply(this,arguments)}})()</script>';
  return page.replace(/<head>/i, () => '<head>' + shim);
}
