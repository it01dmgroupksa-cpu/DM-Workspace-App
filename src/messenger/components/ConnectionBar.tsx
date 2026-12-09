import React, {useEffect, useState} from 'react';
import {ActivityIndicator, StyleSheet, Text, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import type {Messenger} from '../store';
import {t} from '../i18n';

// Says what's happening when it isn't simply "up to date": no network, the server not
// reachable yet, catching up, or messages waiting to send. Nothing shows when all is well.
// Like WhatsApp: opening the app (or a short blip) reconnects quietly with the saved chats on
// screen. The bar shows only when a state lasts: no network after 2 s, still connecting,
// catching up or sending after 4 s. Reopening the app always passes through "connecting"
// for a moment while the live stream comes back; that is not worth a word.
export type BarKind = 'offline' | 'connecting' | 'sending' | 'syncing' | null;
export const BAR_DELAY: Record<Exclude<BarKind, null>, number> = {
  offline: 2_000,
  connecting: 4_000,
  sending: 4_000,
  syncing: 4_000,
};
// Shows `kind` once it has lasted its delay; a different kind starts the wait again, but
// a bar already showing stays up while the trouble goes on (offline -> connecting).
export function useLastingKind(kind: BarKind): BarKind {
  const [shown, setShown] = useState<BarKind>(null);
  useEffect(() => {
    if (!kind) {
      setShown(null);
      return;
    }
    if (shown) {
      setShown(kind);
      return;
    }
    const id = setTimeout(() => setShown(kind), BAR_DELAY[kind]);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);
  return kind ? shown : null;
}

export function ConnectionBar({messenger}: {messenger: Messenger}) {
  const {connection, syncing, cached, recovering, error} = messenger.state;
  const waiting = messenger.pendingCount();
  const queued = waiting ? ` ${t('conn.queued', {n: waiting})}` : '';
  const kind: BarKind =
    connection === 'offline'
      ? 'offline'
      : connection === 'connecting'
      ? 'connecting'
      : waiting
      ? 'sending'
      : syncing && (cached || recovering)
      ? 'syncing'
      : null;
  const shown = useLastingKind(kind);
  let text = '';
  let icon: React.ComponentProps<typeof Ionicons>['name'] | null = null;
  let spin = false;
  if (!shown) return null;
  if (connection === 'offline') {
    text = `${t('conn.offline')}${queued || ` ${t('conn.saved')}`}`;
    icon = 'cloud-offline-outline';
  } else if (connection === 'connecting') {
    text =
      cached && error ? t('conn.unreachable') : t('conn.connecting');
    spin = true;
  } else if (waiting) {
    text = t('conn.sending', {n: waiting});
    spin = true;
  } else if (syncing && (cached || recovering)) {
    text = t('conn.syncing');
    spin = true;
  }
  if (!text) return null;
  return (
    <View
      style={[styles.bar, connection === 'offline' && styles.offline]}
      accessibilityRole="alert">
      {spin ? (
        <ActivityIndicator size="small" color={BRAND.sub} />
      ) : icon ? (
        <Ionicons name={icon} size={16} color="#92400e" />
      ) : null}
      <Text
        style={[styles.text, connection === 'offline' && styles.offlineText]}
        numberOfLines={2}>
        {text}
      </Text>
    </View>
  );
}
const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 7,
    backgroundColor: '#eef2f7',
  },
  offline: {backgroundColor: '#fef3c7'},
  text: {flex: 1, color: BRAND.sub, fontSize: 13},
  offlineText: {color: '#92400e'},
});
