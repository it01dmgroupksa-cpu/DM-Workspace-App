import {NativeModules, Platform} from 'react-native';
import {requireOptionalNativeModule} from 'expo';
import type {PickedFile} from '../components/Composer';
import {t} from '../i18n';
import {clampMessage} from '../length';

// "Share to Durar" from other apps. Android copies the shared files in ShareInbox.kt, the
// iPhone's share extension (ios/DurarShare) leaves them for SharedInbox.swift; either way
// JavaScript takes them once, the person picks a chat (ShareBridge.tsx), and that chat's
// composer receives them (Composer.tsx): photos open in the preview, other files are sent,
// text and links wait in the message box.
export type Shared = {files: PickedFile[]; text: string};

type Raw = {
  files?: {path?: string; name?: string; mime?: string; size?: number}[];
  text?: string;
} | null;

// Builds from before sharing have no takeShared: then nothing is ever waiting.
export async function takeShared(): Promise<Shared | null> {
  try {
    if (Platform.OS === 'android') {
      const m = NativeModules.DmCalls;
      if (typeof m?.takeShared !== 'function') return null;
      return normalizeShared(await m.takeShared());
    }
    if (Platform.OS === 'ios') {
      const m = requireOptionalNativeModule<{takeShared?: () => Raw}>('DmCallKit');
      if (typeof m?.takeShared !== 'function') return null;
      return normalizeShared(m.takeShared());
    }
  } catch {
    /* nothing to share */
  }
  return null;
}

export function normalizeShared(raw: Raw | undefined): Shared | null {
  if (!raw || typeof raw !== 'object') return null;
  const files: PickedFile[] = (Array.isArray(raw.files) ? raw.files : [])
    .filter(f => f && typeof f.path === 'string' && f.path)
    .map(f => {
      const path = f.path!;
      return {
        uri: path.startsWith('file://') ? path : `file://${path}`,
        name: String(f.name || path.split('/').pop() || 'file'),
        mime: String(f.mime || 'application/octet-stream'),
        size: Number(f.size) || 0,
      };
    });
  const text = String(raw.text || '').trim();
  return files.length || text ? {files, text} : null;
}

// One line for the picker: "3 photos, 1 file" or the text itself.
export function describeShared(s: Shared) {
  const photos = s.files.filter(f => /^image\//i.test(f.mime)).length;
  const videos = s.files.filter(f => /^video\//i.test(f.mime)).length;
  const others = s.files.length - photos - videos;
  const count = (n: number, key: 'share.photos' | 'share.videos' | 'share.files') =>
    n ? t(key, {n}) : '';
  const parts = [count(photos, 'share.photos'), count(videos, 'share.videos'), count(others, 'share.files')].filter(Boolean);
  if (parts.length) return parts.join(t('list.sep')) + (s.text ? t('share.and.message') : '');
  return s.text.length > 80 ? clampMessage(s.text, 80).text + '…' : s.text;
}

// The chat picked for a share, until its composer takes it.
let waiting: {id: string; shared: Shared} | null = null;
const listeners = new Set<() => void>();

export function handOver(id: string, shared: Shared) {
  waiting = {id, shared};
  listeners.forEach(l => l());
}
export function takeHandOver(id: string): Shared | null {
  if (!waiting || waiting.id !== id) return null;
  const {shared} = waiting;
  waiting = null;
  return shared;
}
export function onHandOver(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
