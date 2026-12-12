import React from 'react';
import {Image, Linking, Pressable, StyleSheet, Text, View} from 'react-native';
import {BRAND} from '../config';
import {physicalAlign} from '../i18n';
import {isRtl} from '../richtext';
import type {Message} from '../types';

// The preview of the first web address in a text message, under its text: picture, site,
// title and description. A tap anywhere opens the address. Arabic text sits on the right,
// the same way the message's own text does.
export function LinkCard({
  link,
  mine,
  onHold,
}: {
  link: NonNullable<Message['link']>;
  mine: boolean;
  onHold?: () => void;
}) {
  const side = physicalAlign(isRtl(link.title || link.description) ? 'right' : 'left');
  const align = {textAlign: side} as const;
  return (
    <Pressable
      accessibilityRole="link"
      testID={mine ? 'link-card-mine' : 'link-card'}
      style={styles.card}
      onLongPress={onHold}
      onPress={() => {
        Linking.openURL(link.url).catch(() => {});
      }}>
      {link.image?.url ? (
        <Image source={{uri: link.image.url}} style={styles.image} resizeMode="cover" />
      ) : null}
      <View style={styles.text}>
        {link.site ? (
          <Text numberOfLines={1} style={[styles.site, align]}>
            {link.site}
          </Text>
        ) : null}
        {link.title ? (
          <Text numberOfLines={2} style={[styles.title, align]}>
            {link.title}
          </Text>
        ) : null}
        {link.description ? (
          <Text numberOfLines={2} style={[styles.description, align]}>
            {link.description}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

// Same look as a reply quote: a soft darker panel with an accent edge.
const styles = StyleSheet.create({
  card: {
    alignSelf: 'stretch',
    borderStartWidth: 3,
    borderStartColor: BRAND.accent,
    backgroundColor: 'rgba(0,0,0,0.05)',
    borderRadius: 6,
    overflow: 'hidden',
    marginTop: 4,
    marginBottom: 4,
  },
  image: {width: '100%', aspectRatio: 1.91, backgroundColor: '#dde3e6'},
  text: {padding: 6},
  site: {color: BRAND.muted, fontSize: 11.5},
  title: {color: BRAND.accent, fontWeight: '700', fontSize: 13.5, marginTop: 1},
  description: {color: BRAND.sub, fontSize: 13, marginTop: 1},
});
