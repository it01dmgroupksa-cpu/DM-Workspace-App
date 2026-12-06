import React from 'react';
import {Image, StyleSheet, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import type {FileInfo, Message} from '../types';
import {ChatImage} from './ChatImage';

const photoLink = (file: FileInfo) => file.url;
const posterLink = (file: FileInfo) => file.thumbnail;

// What a reply bar shows at its right, as in WhatsApp: a small picture of the photo, sticker or
// video (its poster frame) being answered, or a pin for a location. Links that expired are
// renewed by ChatImage (freshFile); a message still sending shows the picture on this phone.
export function replyThumbKind(m: Message): 'photo' | 'video' | 'location' | null {
  if (m.deleted) return null;
  if (m.kind === 'location' && m.location) return 'location';
  const mime = m.file?.mime || m.upload?.mime || '';
  if (m.kind === 'image' || m.sticker) return 'photo';
  if (m.kind === 'file' && /^video\//.test(mime)) return 'video';
  return null;
}

export function ReplyThumb({m}: {m: Message}) {
  const kind = replyThumbKind(m);
  if (!kind) return null;
  if (kind === 'location')
    return (
      <View style={[styles.thumb, styles.pin]}>
        <Ionicons name="location" size={22} color="#fff" />
      </View>
    );
  const f = m.file;
  const remote = f ? (kind === 'video' ? f.thumbnail : f.url) : undefined;
  const local = kind === 'photo' && !remote ? m.upload?.uri : undefined;
  return (
    <View style={[styles.thumb, m.sticker && styles.sticker]}>
      {remote ? (
        <ChatImage
          m={m}
          pick={kind === 'video' ? posterLink : photoLink}
          boxStyle={StyleSheet.absoluteFill}
          style={styles.image}
          resizeMode={m.sticker ? 'contain' : 'cover'}
          fallback={<View style={styles.gone} />}
        />
      ) : local ? (
        <Image source={{uri: local}} style={styles.image} resizeMode={m.sticker ? 'contain' : 'cover'} />
      ) : null}
      {kind === 'video' ? (
        <View style={styles.play}>
          <Ionicons name="videocam" size={14} color="#fff" />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  thumb: {width: 44, height: 44, borderRadius: 6, overflow: 'hidden', marginHorizontal: 8, backgroundColor: '#e9edef'},
  sticker: {backgroundColor: 'transparent'},
  image: {width: '100%', height: '100%'},
  gone: {flex: 1, backgroundColor: '#cfd6da'},
  pin: {backgroundColor: BRAND.accent, alignItems: 'center', justifyContent: 'center'},
  play: {position: 'absolute', start: 3, bottom: 3},
});
