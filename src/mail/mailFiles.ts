import {Platform} from 'react-native';
import RNBlobUtil from 'react-native-blob-util';

// An attachment (or a message's .eml, or a contacts export) from Durar Mail, opened in the
// phone's own viewer: downloaded to the app's cache (the link is a one-minute panel ticket),
// then Android's "open with" or iPhone's document viewer. Only the newest file is kept.
const DIR = () => `${RNBlobUtil.fs.dirs.CacheDir}/durar-mail`;

export const safeFileName = (name: string) =>
  (String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120) || 'attachment');

const MIME: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  txt: 'text/plain',
  csv: 'text/csv',
  vcf: 'text/vcard',
  eml: 'message/rfc822',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
};
export const mimeOf = (name: string, header?: string | null) => {
  const fromHeader = String(header || '').split(';')[0].trim().toLowerCase();
  if (fromHeader && fromHeader !== 'application/octet-stream') return fromHeader;
  return MIME[String(name).split('.').pop()?.toLowerCase() || ''] || 'application/octet-stream';
};

export async function openMailFile(url: string, name: string): Promise<void> {
  const dir = DIR();
  await RNBlobUtil.fs.unlink(dir).catch(() => {});
  await RNBlobUtil.fs.mkdir(dir).catch(() => {});
  const path = `${dir}/${safeFileName(name)}`;
  const res = await RNBlobUtil.config({path}).fetch('GET', url);
  const info = res.info();
  if (info.status !== 200) {
    await RNBlobUtil.fs.unlink(path).catch(() => {});
    throw new Error(info.status === 401 || info.status === 403 ? 'This link has expired. Open the message again.' : "Couldn't download the file.");
  }
  if (Platform.OS === 'ios') return RNBlobUtil.ios.openDocument(path);
  const headers: Record<string, string> = (info as any).headers || {};
  const type = headers['Content-Type'] || headers['content-type'];
  try {
    await RNBlobUtil.android.actionViewIntent(path, mimeOf(name, type));
  } catch {
    throw new Error('No app on this phone opens this kind of file.');
  }
}
