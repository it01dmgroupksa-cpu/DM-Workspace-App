import React, {useCallback, useEffect, useState} from 'react';
import {ActivityIndicator, FlatList, Modal, Pressable, StyleSheet, Text, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {Ionicons} from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import {BRAND} from '../config';
import {dirStyle, flipIcon, formatDate, t} from '../i18n';
import {dayRange, loadTapLogs, logsText, statesOf, summarize, tapTime, type TapLogs as Logs, type DayState, type Rules} from '../actionButtons';
import {PRAYER} from './ActionBar';
import {useToast} from './Toast';
import type {Person} from '../types';

// A group admin's logs of the group's action buttons: one day at a time (the phone's own day), counts, and
// each person's taps with their times. Copy gives a tab-separated table for Excel.
// Only the people who tapped that day are listed; there is no "not in yet".
const STATE_KEY: Record<DayState, 'acts.in' | 'acts.prayer' | 'acts.out' | 'acts.break' | 'acts.done'> = {
  in: 'acts.in',
  prayer: 'acts.prayer',
  out: 'acts.out',
  break: 'acts.break',
  done: 'acts.done',
};
// Log in / Break set: "in" reads Logged in.
const stateKey = (s: DayState, rules: Rules) => (rules === 'shift' && s === 'in' ? 'acts.logged.in' : STATE_KEY[s]);
const COUNT_STYLE: Record<DayState, {bg: string; fg: string}> = {
  in: {bg: '#e8eefc', fg: BRAND.accent},
  prayer: {bg: '#e6f4f1', fg: PRAYER},
  out: {bg: '#f0f2f5', fg: BRAND.sub},
  break: {bg: '#e6f4f1', fg: PRAYER},
  done: {bg: '#f0f2f5', fg: BRAND.sub},
};

export function TapLogs({
  visible,
  conversationId,
  title,
  people,
  rules,
  onClose,
}: {
  visible: boolean;
  conversationId: string;
  title: string;
  people: Map<string, Person>;
  rules?: Rules;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [toastView, onToast] = useToast();
  const [offset, setOffset] = useState(0);
  const [logs, setLogs] = useState<Logs | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLogs(null);
    setError('');
    try {
      setLogs(await loadTapLogs(conversationId, offset));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [conversationId, offset]);
  useEffect(() => {
    if (visible) load();
  }, [visible, load]);
  useEffect(() => {
    if (!visible) setOffset(0);
  }, [visible]);

  const name = (u: string) => logs?.people?.[u]?.name || people.get(u)?.name || u;
  const summary = logs ? summarize(logs) : null;
  const {from} = dayRange(offset);
  const day = offset === 0 ? t('acts.today') : formatDate(from, {weekday: 'short', day: 'numeric', month: 'short'});

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.root, {paddingTop: insets.top}, dirStyle()]}>
        <View style={styles.head}>
          <Pressable onPress={onClose} style={styles.icon} accessibilityRole="button" accessibilityLabel={t('acts.logs')}>
            <Ionicons name={flipIcon('arrow-back')} size={22} color={BRAND.accent} />
          </Pressable>
          <View style={styles.headText}>
            <Text style={styles.title}>{t('acts.logs')}</Text>
            <Text style={styles.sub} numberOfLines={1}>
              {title}
            </Text>
          </View>
          <Pressable
            disabled={!logs?.taps.length}
            onPress={async () => {
              await Clipboard.setStringAsync(logsText(logs!, name));
              onToast(t('acts.copied'));
            }}
            style={[styles.copy, !logs?.taps.length && styles.disabled]}
            accessibilityRole="button">
            <Text style={styles.copyText}>{t('acts.copy')}</Text>
          </Pressable>
        </View>
        <View style={styles.dayRow}>
          <Pressable onPress={() => setOffset(offset - 1)} style={styles.round} accessibilityLabel={t('acts.prev.day')}>
            <Ionicons name={flipIcon('chevron-back')} size={20} color={BRAND.accent} />
          </Pressable>
          <Text style={styles.day}>{day}</Text>
          <Pressable
            onPress={() => setOffset(Math.min(0, offset + 1))}
            disabled={offset >= 0}
            style={[styles.round, offset >= 0 && styles.disabled]}
            accessibilityLabel={t('acts.next.day')}>
            <Ionicons name={flipIcon('chevron-forward')} size={20} color={BRAND.accent} />
          </Pressable>
        </View>
        {summary ? (
          <View style={styles.counts}>
            {statesOf(rules).map(s => (
              <View key={s} style={[styles.count, {backgroundColor: COUNT_STYLE[s].bg}]}>
                <Text style={[styles.countN, {color: COUNT_STYLE[s].fg}]}>{summary.counts[s]}</Text>
                <Text style={styles.countL} numberOfLines={1}>
                  {t(stateKey(s, rules))}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
        <Text style={styles.hint}>{t('acts.admins.only')}</Text>
        {error ? <Text style={styles.error}>{error}</Text> : null}
        {!summary && !error ? <ActivityIndicator style={{marginTop: 30}} color={BRAND.accent} /> : null}
        {summary ? (
          <FlatList
            data={summary.rows}
            keyExtractor={r => r.user}
            contentContainerStyle={{paddingBottom: insets.bottom + 20}}
            ListEmptyComponent={<Text style={[styles.hint, {textAlign: 'center', marginTop: 24}]}>{t('acts.none.today')}</Text>}
            renderItem={({item}) => (
              <View style={styles.person}>
                <View style={styles.personTop}>
                  <Text style={styles.personName} numberOfLines={1}>
                    {name(item.user)}
                  </Text>
                  <Text style={styles.personState}>{t(stateKey(item.state, rules))}</Text>
                </View>
                <View style={styles.taps}>
                  {item.taps.length ? (
                    item.taps.map(x => {
                      const prayer = x.button.startsWith('prayer') || x.button.startsWith('break');
                      return (
                        <Text
                          key={x.id}
                          style={[styles.tap, {backgroundColor: prayer ? '#e6f4f1' : '#e8eefc', color: prayer ? PRAYER : BRAND.accent}]}>
                          {x.label} {tapTime(x.at)}
                        </Text>
                      );
                    })
                  ) : (
                    <Text style={styles.personState}>—</Text>
                  )}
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
  count: {flex: 1, borderRadius: 12, paddingVertical: 8, paddingHorizontal: 8},
  countN: {fontSize: 20, fontWeight: '700'},
  countL: {fontSize: 11.5, color: BRAND.sub},
  hint: {fontSize: 12.5, color: BRAND.muted, paddingHorizontal: 14, paddingVertical: 8},
  error: {color: '#c62828', paddingHorizontal: 14, paddingVertical: 8},
  person: {paddingHorizontal: 14, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: BRAND.line},
  personTop: {flexDirection: 'row', justifyContent: 'space-between', gap: 8},
  personName: {flex: 1, fontSize: 15, fontWeight: '600', color: BRAND.text},
  personState: {fontSize: 12.5, color: BRAND.sub},
  taps: {flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 5},
  tap: {fontSize: 12, borderRadius: 10, paddingVertical: 2, paddingHorizontal: 8, overflow: 'hidden'},
});
