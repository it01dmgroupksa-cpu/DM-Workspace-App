import React, {useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Linking,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {accuracyText, coordsText, currentFix} from '../location';
import type {MessageLocation} from '../types';
import {dirStyle, mirror, t} from '../i18n';

// "Location" in the attach menu: finds where the phone is (asking for permission the first
// time), shows the address and how accurate the fix is, and sends it when asked. Refresh takes
// a new fix (a first fix indoors can be a few hundred metres out).
export function LocationSheet({
  visible,
  onClose,
  onSend,
}: {
  visible: boolean;
  onClose: () => void;
  onSend: (location: MessageLocation) => void;
}) {
  const [fix, setFix] = useState<MessageLocation | null>(null);
  const [error, setError] = useState('');
  const [finding, setFinding] = useState(false);
  const run = useRef(0);

  function find() {
    const mine = ++run.current;
    setFinding(true);
    setError('');
    currentFix()
      .then(found => mine === run.current && setFix(found.location))
      .catch(e => mine === run.current && setError(e?.message || t('loc.not.found')))
      .finally(() => mine === run.current && setFinding(false));
  }
  useEffect(() => {
    if (visible) {
      setFix(null);
      find();
    } else run.current++; // a fix arriving after closing is dropped
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const denied = /permission|إذن/i.test(error);
  const near = fix ? accuracyText(fix.accuracy) : '';
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={[styles.backdrop, dirStyle()]} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={() => {}}>
          <View style={styles.head}>
            <Text style={styles.heading}>{t('loc.share')}</Text>
            <Pressable onPress={onClose} hitSlop={8} accessibilityLabel={t('close')}>
              <Ionicons name="close" size={24} color={BRAND.sub} />
            </Pressable>
          </View>
          <View style={styles.place}>
            <View style={[styles.pin, error ? styles.pinOff : null]}>
              <Ionicons name={error ? 'location-outline' : 'location'} size={26} color="#fff" />
            </View>
            <View style={styles.grow}>
              {error ? (
                <Text style={styles.error}>{error}</Text>
              ) : fix ? (
                <>
                  <Text style={styles.address} numberOfLines={3}>
                    {fix.address || t('loc.no.address')}
                  </Text>
                  <Text style={styles.sub}>{coordsText(fix)}</Text>
                  {near ? <Text style={styles.sub}>{near}</Text> : null}
                </>
              ) : (
                <Text style={styles.sub}>{t('loc.finding')}</Text>
              )}
            </View>
            {finding ? <ActivityIndicator color={BRAND.accent} /> : null}
          </View>
          {fix && !error ? (
            <Pressable
              style={[styles.send, finding && styles.dim]}
              disabled={finding}
              onPress={() => onSend(fix)}
              accessibilityLabel={t('loc.send.current')}>
              <Ionicons name="send" size={18} color="#fff" style={mirror()} />
              <Text style={styles.sendText}>{t('loc.send.current')}</Text>
            </Pressable>
          ) : null}
          <View style={styles.actions}>
            {denied ? (
              <Pressable style={styles.action} onPress={() => Linking.openSettings().catch(() => {})}>
                <Ionicons name="settings-outline" size={18} color={BRAND.accent} />
                <Text style={styles.actionText}>{t('open.settings')}</Text>
              </Pressable>
            ) : null}
            <Pressable
              style={[styles.action, finding && styles.dim]}
              disabled={finding}
              onPress={find}
              accessibilityLabel={error ? t('try.again') : t('loc.refresh.label')}>
              <Ionicons name="refresh" size={18} color={BRAND.accent} />
              <Text style={styles.actionText}>{error ? t('try.again') : t('loc.refresh')}</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {flex: 1, backgroundColor: 'rgba(0,0,0,0.3)', justifyContent: 'flex-end'},
  sheet: {
    backgroundColor: '#fff',
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 34,
    gap: 14,
  },
  head: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  heading: {fontSize: 17, fontWeight: '700', color: BRAND.text},
  place: {flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56},
  pin: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: BRAND.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pinOff: {backgroundColor: BRAND.muted},
  grow: {flex: 1},
  address: {fontSize: 15, fontWeight: '600', color: BRAND.text},
  sub: {fontSize: 13, color: BRAND.sub, fontVariant: ['tabular-nums']},
  error: {fontSize: 14, color: BRAND.danger},
  send: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 48,
    borderRadius: 24,
    backgroundColor: BRAND.accent,
  },
  sendText: {color: '#fff', fontWeight: '700', fontSize: 15},
  actions: {flexDirection: 'row', justifyContent: 'center', gap: 22},
  action: {flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 6},
  actionText: {color: BRAND.accent, fontWeight: '600', fontSize: 15},
  dim: {opacity: 0.5},
});
