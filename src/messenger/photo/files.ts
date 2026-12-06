import RNBlobUtil from 'react-native-blob-util';
import type {PickedFile} from '../components/Composer';
import {t} from '../i18n';

// Photos picked to send open in the preview first (crop, pen); videos and documents go
// straight through as before. Pure helpers here, the screen in PhotoReview.tsx.
export const isPhoto = (f: {mime: string}) => /^image\//i.test(f.mime);

export const plainPath = (uri: string) =>
  decodeURIComponent(uri.replace(/^file:\/\//, ''));

// Each photo in the preview has its own caption, as in WhatsApp: the caption box follows the
// photo shown.
export const withCaption = (items: PickedFile[], index: number, caption: string) =>
  items.map((f, i) => (i === index ? {...f, caption} : f));
// What is sent: every item's own caption, trimmed ('' when it has none).
export const captionsForSend = (items: PickedFile[]) =>
  items.map(f => ({...f, caption: (f.caption || '').trim()}));
// One file of a batch to send, and its caption: its own when it has one (from the preview);
// otherwise a caption given for the whole batch goes with the first file only.
export function captionOf(f: PickedFile, index: number, batchCaption = '') {
  const {caption, ...file} = f;
  return {file, caption: caption !== undefined ? caption : index === 0 ? batchCaption : ''};
}

// The picked photo as a data URL for the editor page.
export async function photoDataUrl(f: PickedFile) {
  const base64 = await RNBlobUtil.fs.readFile(plainPath(f.uri), 'base64');
  return `data:${f.mime || 'image/jpeg'};base64,${base64}`;
}

// "IMG_0042.HEIC" edited -> "IMG_0042-edited.jpg": the editor always gives back a JPEG.
export function editedName(name: string) {
  const stem = name.replace(/\.[^./\\]+$/, '') || 'photo';
  return `${stem.replace(/-edited$/, '')}-edited.jpg`;
}

// The editor's JPEG (a data URL) saved next to the app's other temporary files.
export async function saveEdited(
  original: PickedFile,
  dataUrl: string,
): Promise<PickedFile> {
  const comma = dataUrl.indexOf(',');
  if (!/^data:image\/jpeg;base64,/.test(dataUrl) || comma < 0)
    throw new Error(t('photo.edited.save.failed'));
  const path = `${RNBlobUtil.fs.dirs.CacheDir}/photo-${Date.now()}-${Math.round(
    Math.random() * 1e6,
  )}.jpg`;
  await RNBlobUtil.fs.writeFile(path, dataUrl.slice(comma + 1), 'base64');
  const size = Number((await RNBlobUtil.fs.stat(path)).size) || 0;
  return {
    uri: 'file://' + path,
    name: editedName(original.name),
    mime: 'image/jpeg',
    size,
    compressed: true, // the editor's JPEG: the panel doesn't encode it again
  };
}
