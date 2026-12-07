import React, {useEffect, useState} from 'react';
import {AppState, Linking, Pressable, StyleSheet, Text, View} from 'react-native';
import * as Notifications from 'expo-notifications';
import * as Device from 'expo-device';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {dirStyle, t} from '../i18n';

// Messages and calls reach a closed app only as notifications (the live stream runs while
// Messenger is open). With them off, nothing arrives and calls never ring, without a
// word: this bar says so over the chat list, with the way to turn them on. Checked again
// each time the app comes back (from Settings).
export function NotificationsOffBar() {
  const [off, setOff] = useState<null | {canAsk: boolean}>(null);
  useEffect(() => {
    if (!Device.isDevice) return;
    let live = true;
    const check = () =>
      Notifications.getPermissionsAsync()
        .then(p => live && setOff(p.granted ? null : {canAsk: p.canAskAgain}))
        .catch(() => {});
    check();
    const sub = AppState.addEventListener('change', s => s === 'active' && check());
    return () => {
      live = false;
      sub.remove();
    };
  }, []);
  if (!off) return null;
  async function turnOn() {
    if (off?.canAsk) {
      const answer = await Notifications.requestPermissionsAsync().catch(() => null);
      if (answer?.granted) return setOff(null);
    }
    Linking.openSettings().catch(() => {});
  }
  return (
    <Pressable
      style={[styles.bar, dirStyle()]}
      onPress={turnOn}
      accessibilityRole="button"
      accessibilityLabel={`${t('notif.off')} ${t('notif.turn.on')}`}>
      <Ionicons name="notifications-off-outline" size={18} color="#92400e" />
      <View style={{flex: 1}}>
        <Text style={styles.text}>{t('notif.off')}</Text>
      </View>
      <Text style={styles.action}>{t('notif.turn.on')}</Text>
    </Pressable>
  );
}
const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 9,
    backgroundColor: '#fef3c7',
  },
  text: {color: '#92400e', fontSize: 13},
  action: {color: BRAND.accent, fontSize: 13, fontWeight: '700'},
});
