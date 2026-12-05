import React from 'react';
import {Alert, Pressable, StyleSheet, Text, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {accuracyText, coordsText, openInMaps} from '../location';
import type {MessageLocation} from '../types';
import {t} from '../i18n';

// A shared location in a chat: a pin, the address (or "Location") with the coordinates under
// it, and "Open in Maps", as WhatsApp shows one without its map picture. Tapping anywhere on
// the card opens the maps app; holding it selects the message like any other bubble.
export function LocationCard({
  location,
  onHold,
  holdDelay,
}: {
  location: MessageLocation;
  onHold?: () => void;
  holdDelay?: number;
}) {
  const open = () =>
    openInMaps(location).catch(error => Alert.alert(t('location'), error.message));
  const near = accuracyText(location.accuracy);
  return (
    <Pressable
      onPress={open}
      onLongPress={onHold}
      delayLongPress={holdDelay}
      style={styles.card}
      accessibilityRole="link"
      accessibilityLabel={
        location.address
          ? t('loc.card.label.address', {address: location.address})
          : t('loc.card.label')
      }>
      <View style={styles.top}>
        <View style={styles.pin}>
          <Ionicons name="location" size={24} color="#fff" />
        </View>
        <View style={styles.grow}>
          <Text style={styles.title} numberOfLines={3}>
            {location.address || t('location')}
          </Text>
          <Text style={styles.sub} numberOfLines={1}>
            {coordsText(location)}
          </Text>
          {near ? <Text style={styles.sub}>{near}</Text> : null}
        </View>
      </View>
      <View style={styles.open}>
        <Ionicons name="map-outline" size={16} color={BRAND.accent} />
        <Text style={styles.openText}>{t('loc.open.maps')}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {minWidth: 230, maxWidth: 280, paddingTop: 2},
  top: {flexDirection: 'row', alignItems: 'center', gap: 10, paddingBottom: 8},
  pin: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: BRAND.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  grow: {flex: 1},
  title: {color: BRAND.text, fontSize: 15, fontWeight: '600'},
  sub: {color: BRAND.sub, fontSize: 12, fontVariant: ['tabular-nums']},
  open: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(0,0,0,0.15)',
  },
  openText: {color: BRAND.accent, fontWeight: '700', fontSize: 14},
});
