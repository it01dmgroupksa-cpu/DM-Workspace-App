import React, {useEffect, useMemo, useState} from 'react';
import {Image, StyleSheet, Text, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {ASSISTANT, BRAND, ERP_ORIGIN, FORMS_BOT, REQUESTS_BOT, STATEMENTS_BOT, TICKETS_BOT} from '../config';
import {hue, initials} from '../format';
import {avatarFile, avatarKey, forgetAvatar, keepAvatar} from '../avatarCache';
import type {Person} from '../types';

// The picture to show: the copy saved on the phone when there is one (drawn at once),
// otherwise the network link, which is saved for next time (avatarCache.ts).
function usePicture(url: string | null, groupId?: string) {
  const key = url ? avatarKey(url, groupId) : null;
  const file = useMemo(() => (key ? avatarFile(key) : null), [key]);
  const [failed, setFailed] = useState<string[]>([]);
  // A fresh link (or a new picture) deserves another try.
  useEffect(() => setFailed([]), [url]);
  useEffect(() => {
    if (key && url) keepAvatar(key, url);
  }, [key, url]);
  const shown = [file, url].find(u => !!u && !failed.includes(u)) || null;
  return {
    shown,
    saved: !!shown && shown === file,
    onError: () => {
      if (shown && shown === file && key) forgetAvatar(key);
      if (shown) setFailed(f => [...f, shown]);
    },
  };
}

export function Avatar({
  person,
  group,
  size = 46,
  groupId,
  image: groupImage,
}: {
  person?: Person;
  group?: boolean;
  size?: number;
  groupId?: string;
  // The group's own picture, when it has one.
  image?: string | null;
}) {
  const url = group
    ? groupImage || null
    : person?.image && person.user !== ASSISTANT
    ? person.image.startsWith('http')
      ? person.image
      : ERP_ORIGIN + person.image
    : null;
  const picture = usePicture(url, group ? groupId || '' : undefined);
  const box = {width: size, height: size, borderRadius: size / 2};
  const img = picture.shown ? (
    <Image
      source={{uri: picture.shown}}
      style={[StyleSheet.absoluteFill, box]}
      onError={picture.onError}
      // No fade-in and a small decode: lists of pictures scroll without flicker.
      fadeDuration={0}
      resizeMethod="resize"
    />
  ) : null;
  if (group)
    return (
      <View
        style={[
          styles.base,
          box,
          {backgroundColor: `hsl(${hue(groupId || '')}, 45%, 46%)`},
        ]}>
        {picture.saved ? null : (
          <Ionicons name="people" size={size * 0.5} color="#fff" />
        )}
        {img}
      </View>
    );
  if (person?.user === REQUESTS_BOT || person?.user === TICKETS_BOT || person?.user === STATEMENTS_BOT || person?.user === FORMS_BOT)
    return (
      <View style={[styles.base, box, {backgroundColor: BRAND.accent}]}>
        <Ionicons name={person.user === TICKETS_BOT ? 'headset' : person.user === STATEMENTS_BOT ? 'receipt' : person.user === FORMS_BOT ? 'calendar' : 'document-text'} size={size * 0.46} color="#fff" />
      </View>
    );
  if (person?.user === ASSISTANT)
    return (
      <View style={[styles.base, box, {backgroundColor: BRAND.accent}]}>
        <Ionicons name="sparkles" size={size * 0.46} color="#fff" />
      </View>
    );
  return (
    <View
      style={[
        styles.base,
        box,
        {backgroundColor: `hsl(${hue(person?.user || '')}, 45%, 46%)`},
      ]}>
      {/* A saved picture opens in a moment: no initials flashing under it. */}
      {picture.saved ? null : (
        <Text style={[styles.initials, {fontSize: size * 0.36}]}>
          {initials(person?.name || '?')}
        </Text>
      )}
      {img}
    </View>
  );
}
const styles = StyleSheet.create({
  base: {alignItems: 'center', justifyContent: 'center', overflow: 'hidden'},
  initials: {color: '#fff', fontWeight: '700'},
});
