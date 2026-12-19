import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {AppState, Linking, Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {Ionicons} from '@expo/vector-icons';
import type {StackScreenProps} from '@react-navigation/stack';
import {BRAND} from '../config';
import {dirStyle, mirror, t, type StringKey} from '../i18n';
import {appName} from '../../appName';
import {nativeCalls} from '../nativeCalls';
import {guideDone, setGuideDone, STEPS, thisPhone} from '../batteryGuide';
import type {MessengerStack} from '../navigation';

// "Background settings" (Android): the steps that keep the app running in the background on
// this phone's brand (batteryGuide.ts), a button to the app's page in the phone's settings, and
// "I've done these steps", which the call check then counts as done. Other Android phones get
// the one step every Android phone has. Nothing opens by itself.

const GENERIC: StringKey[] = ['bg.generic.1'];

export function BatteryGuideScreen({navigation}: StackScreenProps<MessengerStack, 'BatteryGuide'>) {
  const phone = useMemo(() => thisPhone(), []);
  const app = appName();
  const steps = phone ? STEPS[phone.brand] : GENERIC;
  const [done, setDone] = useState(false);
  // Android's own "ignore battery optimisation" (builds with the call check): asked straight
  // from here while it is still restricted.
  const [restricted, setRestricted] = useState(false);

  const refresh = useCallback(() => {
    nativeCalls.batteryExempt().then(ok => setRestricted(!ok), () => setRestricted(false));
  }, []);
  useEffect(() => {
    if (phone) guideDone(phone.brand).then(setDone, () => {});
    refresh();
    // Back from the phone's settings: Android's own setting may have changed.
    const sub = AppState.addEventListener('change', state => state === 'active' && refresh());
    return () => sub.remove();
  }, [phone, refresh]);

  const markDone = () => {
    if (!phone) return navigation.goBack();
    setDone(true);
    void setGuideDone(phone.brand, true);
  };

  return (
    <SafeAreaView style={[styles.root, dirStyle()]} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <Pressable onPress={() => navigation.goBack()} style={styles.headerBtn} accessibilityLabel={t('back')}>
          <Ionicons name="arrow-back" size={23} color="#fff" style={mirror()} />
        </Pressable>
        <Text style={styles.heading}>{t('bg.title')}</Text>
      </View>
      <ScrollView style={styles.body} contentContainerStyle={styles.content}>
        <Text style={styles.intro}>
          {phone ? t('bg.intro', {brand: phone.label, app}) : t('bg.intro.other', {app})}
        </Text>
        {steps.map((key, i) => (
          <View key={key} style={styles.step}>
            <Text style={styles.number}>{i + 1}</Text>
            <Text style={styles.stepText}>{t(key, {app})}</Text>
          </View>
        ))}
        {restricted ? (
          <Pressable
            onPress={() => {
              nativeCalls.requestBatteryExemption();
              setTimeout(refresh, 1500);
            }}
            style={styles.action}
            accessibilityRole="button">
            <Ionicons name="battery-charging-outline" size={22} color={BRAND.navy} />
            <Text style={styles.actionText}>{t('bg.allow.background')}</Text>
          </Pressable>
        ) : null}
        <Pressable
          onPress={() => Linking.openSettings().catch(() => {})}
          style={styles.primary}
          accessibilityRole="button">
          <Ionicons name="settings-outline" size={20} color="#fff" />
          <Text style={styles.primaryText}>{t('diag.open.settings')}</Text>
        </Pressable>
        {done ? (
          <View style={styles.doneNote}>
            <Ionicons name="checkmark-circle" size={22} color="#16a34a" />
            <Text style={styles.doneText}>{t('bg.done.note')}</Text>
          </View>
        ) : phone ? (
          <Pressable onPress={markDone} style={styles.action} accessibilityRole="button">
            <Ionicons name="checkmark-done-outline" size={22} color={BRAND.navy} />
            <Text style={styles.actionText}>{t('bg.done')}</Text>
          </Pressable>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: BRAND.navy},
  header: {flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 12},
  headerBtn: {padding: 6},
  heading: {color: '#fff', fontSize: 21, fontWeight: '700'},
  body: {flex: 1, backgroundColor: BRAND.bg},
  content: {padding: 14, paddingBottom: 40, gap: 10},
  intro: {color: BRAND.text, fontSize: 15, lineHeight: 22},
  step: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    padding: 14,
    borderRadius: 12,
    backgroundColor: BRAND.card,
  },
  number: {
    width: 26,
    height: 26,
    borderRadius: 13,
    overflow: 'hidden',
    textAlign: 'center',
    lineHeight: 26,
    color: '#fff',
    fontWeight: '700',
    backgroundColor: BRAND.accent,
  },
  stepText: {flex: 1, color: BRAND.text, fontSize: 15, lineHeight: 22},
  primary: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    padding: 14,
    borderRadius: 12,
    backgroundColor: BRAND.navy,
    marginTop: 6,
  },
  primaryText: {color: '#fff', fontSize: 15, fontWeight: '700'},
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: 12,
    backgroundColor: BRAND.card,
  },
  actionText: {color: BRAND.navy, fontSize: 15, fontWeight: '600'},
  doneNote: {flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14, borderRadius: 12, backgroundColor: BRAND.accentSoft},
  doneText: {flex: 1, color: BRAND.text, fontSize: 14, lineHeight: 20},
});
