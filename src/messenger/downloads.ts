import {Alert, Platform, Share} from 'react-native';
import RNBlobUtil from 'react-native-blob-util';
import type {FileInfo} from './types';
import {t} from './i18n';

// Saving and printing a chat's file inside the app, never through the browser.
// - Android: Save puts it in Downloads through the phone's Download Manager (with its
//   notification); Print/open hands the saved file to an app that opens it (a PDF viewer or
//   Photos, which print).
// - iPhone: both open the share sheet with the file, which has Save to Files and Print.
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

// Into the app's own cache (only the latest is kept), for the share sheet or another app.
async function fetchToCache(file: FileInfo) {
  await RNBlobUtil.fs.unlink(SHARE_DIR).catch(() => {});
  await RNBlobUtil.fs.mkdir(SHARE_DIR).catch(() => {});
  const path = `${SHARE_DIR}/${safeName(file.name)}`;
  const res = await RNBlobUtil.config({path}).fetch('GET', downloadUrl(file.url!));
  const status = res.info().status;
  if (status === 403) throw new Error(t('downloads.not.permitted'));
  if (status !== 200) throw new Error(t('download.failed'));
  return path;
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

// "Save" / "Download".
export async function saveFile(file: FileInfo) {
  refused(file);
  if (Platform.OS === 'ios') return shareSheet(await fetchToCache(file), file);
  const path = await saveAndroid(file);
  Alert.alert(t('download.saved'), file.name, [
    {text: t('ok'), style: 'cancel'},
    {text: t('open'), onPress: () => openWithApp(path, file).catch(() => {})},
  ]);
}

// "Print": on iPhone the share sheet has Print; on Android the file opens in an app that prints.
export async function printFile(file: FileInfo) {
  refused(file);
  if (Platform.OS === 'ios') return shareSheet(await fetchToCache(file), file);
  return openWithApp(await saveAndroid(file), file);
}

async function openWithApp(path: string, file: FileInfo) {
  try {
    await RNBlobUtil.android.actionViewIntent(path, file.mime || 'application/octet-stream');
  } catch {
    throw new Error(t('download.no.app'));
  }
}

// Android only: its WebView can't show a PDF, so ERP's PDF of a document (an approval card's PDF
// button) goes into the app's cache and opens in the phone's PDF viewer; Back comes back here.
// The link carries the Messenger ERP session, so ERP checks who may print it. Returns '' when it
// opened, otherwise why not: 'failed' (ERP sent no PDF) or 'no-app'.
const DOC_DIR = `${RNBlobUtil.fs.dirs.CacheDir}/doc-pdf`;
export async function openErpPdf(url: string, name: string): Promise<'' | 'failed' | 'no-app'> {
  await RNBlobUtil.fs.unlink(DOC_DIR).catch(() => {});
  await RNBlobUtil.fs.mkdir(DOC_DIR).catch(() => {});
  const path = `${DOC_DIR}/${safeName(name)}.pdf`;
  try {
    const res = await RNBlobUtil.config({path, timeout: 60_000}).fetch('GET', url);
    const info = res.info();
    const type = String(info.headers?.['Content-Type'] ?? info.headers?.['content-type'] ?? '');
    if (info.status !== 200 || !/pdf/i.test(type)) return 'failed';
  } catch {
    return 'failed';
  }
  try {
    await RNBlobUtil.android.actionViewIntent(path, 'application/pdf');
    return '';
  } catch {
    return 'no-app';
  }
}
