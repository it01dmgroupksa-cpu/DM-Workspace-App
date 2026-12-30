import React, {useCallback, useEffect, useRef, useState} from 'react';
import {ActivityIndicator, FlatList, Modal, Pressable, StyleSheet, Text, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {Ionicons} from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import {BRAND} from '../config';
import {dirStyle, flipIcon, formatDate, t} from '../i18n';
import {byPerson, loadBiometric, punchesText, saudiDate, saudiTime, type BiometricDay} from '../biometricLogs';
import {PRAYER} from './ActionBar';
import {useToast} from './Toast';

// The office's biometric machine for the group's admins: one Saudi day at a time, each person's punches with their
// times. Pull down to refresh. Copy gives a tab-separated table for Excel.
export function BiometricLogs({
  visible,
  conversationId,
  title,
  onClose,
}: {
  visible: boolean;
  conversationId: string;
  title: string;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [toastView, onToast] = useToast();
  const [offset, setOffset] = useState(0);
  const [day, setDay] = useState<BiometricDay | null>(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const asked = useRef(0); // only the newest request's answer is shown (quick taps through the days)

  const load = useCallback(
    async (keep = false) => {
      const mine = ++asked.current;
      if (!keep) setDay(null);
      setError('');
      try {
        const next = await loadBiometric(conversationId, offset);
        if (mine === asked.current) setDay(next);
      } catch (e) {
        if (mine === asked.current) setError(e instanceof Error ? e.message : String(e));
      }
    },
    [conversationId, offset],
  );
  useEffect(() => {
    if (visible) load();
  }, [visible, load]);
  useEffect(() => {
    if (!visible) setOffset(0);
  }, [visible]);

  const rows = day ? byPerson(day.punches) : [];
  const dayName =
    offset === 0 ? t('acts.today') : formatDate(new Date(`${saudiDate(offset)}T12:00:00`), {weekday: 'short', day: 'numeric', month: 'short'});

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.root, {paddingTop: insets.top}, dirStyle()]}>
        <View style={styles.head}>
          <Pressable onPress={onClose} style={styles.icon} accessibilityRole="button" accessibilityLabel={t('bio.title')}>
            <Ionicons name={flipIcon('arrow-back')} size={22} color={BRAND.accent} />
          </Pressable>
          <View style={styles.headText}>
            <Text style={styles.title}>{t('bio.title')}</Text>
            <Text style={styles.sub} numberOfLines={1}>
              {title}
            </Text>
          </View>
          <Pressable
            disabled={!day?.punches.length}
            onPress={async () => {
              await Clipboard.setStringAsync(punchesText(day!));
              onToast(t('acts.copied'));
            }}
            style={[styles.copy, !day?.punches.length && styles.disabled]}
            accessibilityRole="button">
            <Text style={styles.copyText}>{t('acts.copy')}</Text>
          </Pressable>
        </View>
        <View style={styles.dayRow}>
          <Pressable onPress={() => setOffset(offset - 1)} style={styles.round} accessibilityLabel={t('acts.prev.day')}>
            <Ionicons name={flipIcon('chevron-back')} size={20} color={BRAND.accent} />
          </Pressable>
          <Text style={styles.day}>{dayName}</Text>
          <Pressable
            onPress={() => setOffset(Math.min(0, offset + 1))}
            disabled={offset >= 0}
            style={[styles.round, offset >= 0 && styles.disabled]}
            accessibilityLabel={t('acts.next.day')}>
            <Ionicons name={flipIcon('chevron-forward')} size={20} color={BRAND.accent} />
          </Pressable>
        </View>
        {day ? (
          <View style={styles.counts}>
            <View style={styles.count}>
              <Text style={styles.countN}>{rows.length}</Text>
              <Text style={styles.sub}>{t('bio.people')}</Text>
            </View>
            <View style={styles.count}>
              <Text style={styles.countN}>{day.punches.length}</Text>
              <Text style={styles.sub}>{t('bio.punches')}</Text>
            </View>
          </View>
        ) : null}
        <Text style={styles.hint}>{t('bio.hint')}</Text>
        {error ? (
          <Pressable onPress={() => load()} accessibilityRole="button">
            <Text style={styles.error}>{error}</Text>
            <Text style={[styles.copyText, {paddingHorizontal: 14}]}>{t('bio.refresh')}</Text>
          </Pressable>
        ) : null}
        {!day && !error ? <ActivityIndicator style={{marginTop: 30}} color={BRAND.accent} /> : null}
        {day ? (
          <FlatList
            data={rows}
            keyExtractor={r => r.employee}
            contentContainerStyle={{paddingBottom: insets.bottom + 20}}
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await load(true);
              setRefreshing(false);
            }}
            ListEmptyComponent={<Text style={[styles.hint, {textAlign: 'center', marginTop: 24}]}>{t('bio.none')}</Text>}
            renderItem={({item}) => (
              <View style={styles.person}>
                <View style={styles.personTop}>
                  <Text style={styles.personName} numberOfLines={1}>
                    {item.name}
                  </Text>
                  <Text style={styles.sub}>{item.employee}</Text>
                </View>
                <View style={styles.punches}>
                  {item.punches.map(p => {
                    const out = p.direction === 'OUT';
                    return (
                      <Text key={p.id} style={[styles.punch, {backgroundColor: out ? '#e6f4f1' : '#e8eefc', color: out ? PRAYER : BRAND.accent}]}>
                        {t(out ? 'bio.out' : 'bio.in')} {saudiTime(p.at)}
                      </Text>
                    );
                  })}
                </View>
              </View>
            )}
          />
        ) : null}
        {toastView}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#fff'},
  head: {flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 8, paddingVertical: 8, backgroundColor: '#f0f2f5'},
  icon: {padding: 8},
  headText: {flex: 1, minWidth: 0},
  title: {fontSize: 17, fontWeight: '700', color: BRAND.text},
  sub: {fontSize: 13, color: BRAND.sub},
  copy: {borderWidth: 1, borderColor: '#c9d4f2', borderRadius: 18, paddingVertical: 7, paddingHorizontal: 14, backgroundColor: '#fff'},
  copyText: {color: BRAND.accent, fontWeight: '600', fontSize: 14},
  disabled: {opacity: 0.4},
  dayRow: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: BRAND.line},
  round: {width: 40, height: 40, borderRadius: 20, backgroundColor: '#f0f2f5', alignItems: 'center', justifyContent: 'center'},
  day: {fontSize: 16, fontWeight: '700', color: BRAND.text},
  counts: {flexDirection: 'row', gap: 6, paddingHorizontal: 14, paddingTop: 12},
  count: {flex: 1, borderRadius: 12, paddingVertical: 8, paddingHorizontal: 8, backgroundColor: '#e8eefc'},
  countN: {fontSize: 20, fontWeight: '700', color: BRAND.accent},
  hint: {fontSize: 12.5, color: BRAND.muted, paddingHorizontal: 14, paddingVertical: 8},
  error: {color: '#c62828', paddingHorizontal: 14, paddingVertical: 8},
  person: {paddingHorizontal: 14, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: BRAND.line},
  personTop: {flexDirection: 'row', justifyContent: 'space-between', gap: 8},
  personName: {flex: 1, fontSize: 15, fontWeight: '600', color: BRAND.text},
  punches: {flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 5},
  punch: {fontSize: 12, borderRadius: 10, paddingVertical: 2, paddingHorizontal: 8, overflow: 'hidden'},
});
