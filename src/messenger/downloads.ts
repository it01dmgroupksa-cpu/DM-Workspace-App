import {Alert, Platform, Share} from 'react-native';
import RNBlobUtil from 'react-native-blob-util';
import type {FileInfo} from './types';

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
  if (!file.url) throw new Error('This file is not ready yet.');
  if (file.canDownload === false) throw new Error('Downloads are not permitted.');
}

// Into the app's own cache (only the latest is kept), for the share sheet or another app.
async function fetchToCache(file: FileInfo) {
  await RNBlobUtil.fs.unlink(SHARE_DIR).catch(() => {});
  await RNBlobUtil.fs.mkdir(SHARE_DIR).catch(() => {});
  const path = `${SHARE_DIR}/${safeName(file.name)}`;
  const res = await RNBlobUtil.config({path}).fetch('GET', downloadUrl(file.url!));
  const status = res.info().status;
  if (status === 403) throw new Error('Downloads are not permitted.');
  if (status !== 200) throw new Error('The file could not be downloaded. Try again.');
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
      description: 'Downloaded from Messenger',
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
  Alert.alert('Saved to Downloads', file.name, [
    {text: 'OK', style: 'cancel'},
    {text: 'Open', onPress: () => openWithApp(path, file).catch(() => {})},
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
    throw new Error('No app on this phone can open this file. It is in Downloads.');
  }
}
