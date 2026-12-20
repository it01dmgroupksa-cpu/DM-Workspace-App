import RNBlobUtil from 'react-native-blob-util';
import {currentSession, erpCall, sessionEnded} from './session';
import {t} from './i18n';
import {withStatus} from './errors';
import {directOperation, isUseRelay} from './direct';
import {
  abandonUpload,
  resumableUpload,
  SINGLE_REQUEST_BYTES,
  singleUpload,
} from './upload';

// One call to the durar_messenger Server Script, as Messenger's own ERP session
// (session.tsx). The script proves who the employee is.
export async function relay<T = any>(
  operation: string,
  data: Record<string, unknown> = {},
): Promise<T> {
  const session = currentSession();
  if (!session) throw new Error(t('sign.in.to.messenger'));
  try {
    // The direct path first (direct.ts); it hands back to the relay when the panel was not asked.
    try {
      return await directOperation<T>(
        async (method, body) => (await erpCall(method, body, session.sid)).message,
        session.sid,
        operation,
        data,
      );
    } catch (error) {
      if (!isUseRelay(error)) throw error;
    }
    const {message} = await erpCall<T>(
      'durar_messenger',
      {operation, data: JSON.stringify(data)},
      session.sid,
    );
    return message;
  } catch (error: any) {
    // ERP refused the session itself: signed out, password changed, no longer an
    // active employee. A script older than this app ("not available") is not that.
    if (
      (error.status === 401 || error.status === 403) &&
      !/operation is not available/i.test(error.message) &&
      currentSession() === session
    )
      sessionEnded(error.message);
    throw withStatus(error.message, error.status);
  }
}
export {withStatus};

// Files go to the panel with a one-chat upload ticket. Small files go in one request;
// bigger ones in resumable chunks, so a dropped connection costs only the last chunk
// (see upload.ts). `onProgress` gets 0-1, `onTask` a function that cancels the upload,
// and `uploadId` / `onSession` carry a half-done upload across an app restart.
export async function uploadFile(
  conversationId: string,
  file: {
    uri: string;
    name: string;
    mime: string;
    size?: number;
    original?: boolean;
    compressed?: boolean;
  },
  onProgress?: (fraction: number) => void,
  onTask?: (cancel: () => void) => void,
  resume?: {uploadId?: string; onSession?: (id: string) => void},
) {
  const ticketUrl = async () =>
    (
      await relay<{url: string; maxBytes: number}>('files.ticket', {
        conversationId,
      })
    ).url;
  return uploadWith(ticketUrl, file, onProgress, onTask, resume);
}
// A file for a broadcast list: uploaded once (to the direct chat with the list's first
// recipient), then the panel copies it to everyone on the list (broadcasts.send).
export function uploadBroadcastFile(
  listId: string,
  file: {uri: string; name: string; mime: string; size?: number; original?: boolean; compressed?: boolean},
  onProgress?: (fraction: number) => void,
) {
  const ticketUrl = async () =>
    (await relay<{url: string}>('broadcasts.ticket', {listId})).url;
  return uploadWith(ticketUrl, file, onProgress);
}
async function uploadWith(
  ticketUrl: () => Promise<string>,
  file: {uri: string; name: string; mime: string; size?: number; original?: boolean; compressed?: boolean},
  onProgress?: (fraction: number) => void,
  onTask?: (cancel: () => void) => void,
  resume?: {uploadId?: string; onSession?: (id: string) => void},
) {
  const hooks = {onProgress, onTask, ...resume};
  const size =
    Number(
      (
        await RNBlobUtil.fs
          .stat(plainPath(file.uri))
          .catch(() => ({size: file.size || 0}))
      ).size,
    ) || 0;
  if (size && size <= SINGLE_REQUEST_BYTES && !resume?.uploadId)
    return singleUpload(await ticketUrl(), file, hooks);
  return resumableUpload(ticketUrl, file, hooks);
}
// A collection visit photo: uploaded to the collector's chat with Durar Assistant
// (visits.ticket), then the panel posts it to the collection groups (visits.collection).
export async function sendCollectionVisit(
  file: {uri: string; name: string; mime: string; size?: number; compressed?: boolean},
  input: {clientId: string; body: string; location?: {lat: number; lng: number; accuracy?: number; address?: string}},
): Promise<{sentTo: string[]}> {
  const ticketUrl = async () => (await relay<{url: string}>('visits.ticket', {})).url;
  const uploaded = await uploadWith(ticketUrl, file);
  return relay('visits.collection', {...input, fileId: uploaded.id});
}
// A group's picture: a small image, uploaded like any chat file but on an "avatar"
// ticket, so a member can set it even where only admins may post messages.
export async function uploadGroupImage(
  conversationId: string,
  file: {uri: string; name: string; mime: string},
) {
  const {url} = await relay<{url: string}>('files.ticket', {
    conversationId,
    avatar: true,
  });
  return singleUpload(url, file, {});
}
// Making a sticker: the picture goes to the panel, which sends it back with its background
// removed (a PNG; nothing is kept there). Uses the chat's upload ticket, like sending a file.
export async function removeBackground(
  conversationId: string,
  file: {uri: string; mime: string},
): Promise<{uri: string; mime: string}> {
  const {url} = await relay<{url: string}>('files.ticket', {conversationId});
  const target = url.replace('/api/messenger/v1/files?', '/api/messenger/v1/stickers/cutout?');
  const path = `${RNBlobUtil.fs.dirs.CacheDir}/cutout-${Date.now()}.png`;
  let response;
  try {
    response = await RNBlobUtil.config({path}).fetch(
      'POST',
      target,
      {'Content-Type': file.mime || 'image/jpeg'},
      RNBlobUtil.wrap(plainPath(file.uri)),
    );
  } catch {
    await RNBlobUtil.fs.unlink(path).catch(() => {});
    throw withStatus(t('cutout.offline'), 0);
  }
  const status = response.info().status;
  if (status !== 200) {
    let message = t('cutout.failed');
    try {
      message = JSON.parse(await RNBlobUtil.fs.readFile(path, 'utf8'))?.error || message;
    } catch {}
    await RNBlobUtil.fs.unlink(path).catch(() => {});
    throw withStatus(message, status);
  }
  return {uri: 'file://' + path, mime: 'image/png'};
}
const plainPath = (uri: string) =>
  decodeURIComponent(uri.replace(/^file:\/\//, ''));
// Cancel a half-done upload so the server frees its space.
export async function cancelRemoteUpload(
  conversationId: string,
  uploadId: string,
) {
  try {
    const {url} = await relay<{url: string}>('files.ticket', {conversationId});
    await abandonUpload(url, uploadId);
  } catch {
    /* the server sweeps it after a day */
  }
}
