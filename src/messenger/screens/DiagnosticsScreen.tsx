import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator,
  AppState,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import * as Notifications from 'expo-notifications';
import {requestRecordingPermissionsAsync} from 'expo-audio';
import * as ImagePicker from 'expo-image-picker';
import {SafeAreaView} from 'react-native-safe-area-context';
import {Ionicons} from '@expo/vector-icons';
import type {StackScreenProps} from '@react-navigation/stack';
import {BRAND} from '../config';
import {nativeCalls, type Diagnostics} from '../nativeCalls';
import {thisDevice} from '../device';
import {checks, iosChecks, type Check, type Level} from '../callCheck';
import {BRAND_KEY, brandCheck} from '../batteryGuide';
import type {MessengerStack} from '../navigation';
import {appName} from '../../appName';
import {dirStyle, mirror, t} from '../i18n';
import {UPDATE_NUMBER} from '../release';

// "Call check" (the calling settings): everything on this phone that can stop a call
// ringing or connecting, each with a light, why it matters, and a button that fixes it.
// Permissions are asked in the app first; system settings open only when the person taps
// a button, never by themselves. Plus a test ringtone, a test call, and this phone's own
// trail of call steps to share with IT (DmCallsModule.diagnostics / fix). On iPhone,
// only what iOS lets an app read: permissions and whether this phone is registered.

const IOS = Platform.OS === 'ios';

const COLORS: Record<Level, string> = {
  ok: '#16a34a',
  warn: '#d97706',
  bad: BRAND.danger,
};

export function DiagnosticsScreen({
  navigation,
}: StackScreenProps<MessengerStack, 'Diagnostics'>) {
  const [d, setD] = useState<Diagnostics | null | undefined>(undefined);
  const [iosList, setIosList] = useState<Check[] | undefined>(undefined);
  // Android phones whose brand stops apps in the background: the guide's line (batteryGuide.ts).
  const [brand, setBrand] = useState<Check | null>(null);
  const [ringing, setRinging] = useState(false);
  const [events, setEvents] = useState('');
  const stopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refresh = useCallback(() => {
    if (IOS) {
      iosChecks().then(setIosList);
      return;
    }
    nativeCalls.diagnostics().then(setD);
    nativeCalls.callEvents().then(setEvents);
    brandCheck().then(setBrand, () => {});
  }, []);

  // Back from a settings page: check again.
  useEffect(() => {
    refresh();
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') refresh();
    });
    return () => sub.remove();
  }, [refresh]);
  // Back from the background settings guide (in the app): its line may be done now.
  useEffect(
    () =>
      navigation.addListener('focus', () => {
        if (!IOS) brandCheck().then(setBrand, () => {});
      }),
    [navigation],
  );

  const stopRingtone = useCallback(() => {
    if (stopTimer.current) clearTimeout(stopTimer.current);
    stopTimer.current = null;
    nativeCalls.testRingtone(false);
    setRinging(false);
  }, []);
  useEffect(() => stopRingtone, [stopRingtone]);

  const toggleRingtone = () => {
    if (ringing) return stopRingtone();
    nativeCalls.testRingtone(true);
    setRinging(true);
    stopTimer.current = setTimeout(stopRingtone, 10000);
  };

  // Runtime permissions are asked in the app first; only a permission Android will no
  // longer ask for (refused twice) sends the person to the app's settings.
  const fix = async (key: string) => {
    if (key === BRAND_KEY) return navigation.navigate('BatteryGuide');
    const ask =
      key === 'notifications'
        ? () => Notifications.requestPermissionsAsync()
        : key === 'microphone'
        ? () => requestRecordingPermissionsAsync()
        : key === 'camera'
        ? () => ImagePicker.requestCameraPermissionsAsync()
        : null;
    if (IOS) {
      const result = ask ? await ask().catch(() => null) : null;
      if (!result || (!result.granted && result.canAskAgain === false))
        Linking.openSettings().catch(() => {});
    } else if (ask) {
      const result = await ask().catch(() => null);
      if (result && !result.granted && result.canAskAgain === false)
        nativeCalls.fix(key);
    } else nativeCalls.fix(key);
    setTimeout(refresh, 700); // ring mode and volume change in place
  };

  const share = () =>
    Share.share({
      message: `${appName()} call check\n${d?.device} · Android ${d?.android} · app ${d?.appVersion}${
        UPDATE_NUMBER != null ? ` · update ${UPDATE_NUMBER}` : ''
      }\n\n${events}`,
    }).catch(() => {});

  const list = IOS
    ? iosList ?? []
    : d
    ? [...checks(d, thisDevice.tokens().length > 0), ...(brand ? [brand] : [])]
    : [];
  const loading = IOS ? iosList === undefined : d === undefined;
  const problems = list.filter(c => c.level === 'bad').length;

  return (
    <SafeAreaView style={[styles.root, dirStyle()]} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <Pressable
          onPress={() => navigation.goBack()}
          style={styles.headerBtn}
          accessibilityLabel={t('back')}>
          <Ionicons name="arrow-back" size={23} color="#fff" style={mirror()} />
        </Pressable>
        <Text style={styles.heading}>{t('diag.title')}</Text>
      </View>
      <ScrollView style={styles.body} contentContainerStyle={styles.content}>
        {loading ? (
          <ActivityIndicator color={BRAND.navy} style={styles.loading} />
        ) : !IOS && !d ? (
          <>
            <Text style={styles.note}>{t('diag.needs.update')}</Text>
            {/* The brand's background settings need no native call check. */}
            {brand ? (
              <View style={styles.row}>
                <View style={[styles.dot, {backgroundColor: COLORS[brand.level]}]} />
                <View style={styles.flex}>
                  <Text style={styles.title}>{brand.title}</Text>
                  <Text style={styles.detail}>{brand.detail}</Text>
                </View>
                {brand.level !== 'ok' ? (
                  <Pressable
                    onPress={() => void fix(brand.key)}
                    style={styles.fixBtn}
                    accessibilityLabel={t('diag.fix.label', {fix: brand.fixLabel || '', title: brand.title})}>
                    <Text style={styles.fixText}>{brand.fixLabel}</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </>
        ) : (
          <>
            <View
              style={[
                styles.summary,
                {backgroundColor: problems ? '#fdecea' : BRAND.accentSoft},
              ]}>
              <Ionicons
                name={problems ? 'alert-circle' : 'checkmark-circle'}
                size={26}
                color={problems ? BRAND.danger : '#16a34a'}
              />
              <Text style={styles.summaryText}>
                {problems
                  ? t('diag.problems', {n: problems})
                  : t('diag.ready')}
              </Text>
            </View>

            {list.map(c => (
              <View key={c.key} style={styles.row}>
                <View style={[styles.dot, {backgroundColor: COLORS[c.level]}]} />
                <View style={styles.flex}>
                  <Text style={styles.title}>{c.title}</Text>
                  <Text style={styles.detail}>{c.detail}</Text>
                </View>
                {c.level !== 'ok' && c.fixLabel ? (
                  <Pressable
                    onPress={() => void fix(c.key)}
                    style={styles.fixBtn}
                    accessibilityLabel={t('diag.fix.label', {fix: c.fixLabel, title: c.title})}>
                    <Text style={styles.fixText}>{c.fixLabel}</Text>
                  </Pressable>
                ) : null}
              </View>
            ))}

            {IOS || !d ? (
              <Text style={styles.note}>{t('diag.ios.note')}</Text>
            ) : (
            <>
            <Text style={styles.section}>{t('diag.try.it')}</Text>
            <Pressable onPress={toggleRingtone} style={styles.action}>
              <Ionicons
                name={ringing ? 'stop-circle-outline' : 'musical-notes-outline'}
                size={22}
                color={BRAND.navy}
              />
              <Text style={styles.actionText}>
                {ringing ? t('diag.stop.ringtone') : t('diag.test.ringtone')}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => nativeCalls.testCallScreen()}
              style={styles.action}>
              <Ionicons name="call-outline" size={22} color={BRAND.navy} />
              <Text style={styles.actionText}>{t('diag.test.call.screen')}</Text>
            </Pressable>
            <Text style={styles.note}>
              {t('diag.test.note', {last: d.lastRing})}
            </Text>

            <Text style={styles.section}>{t('diag.this.phone')}</Text>
            <Text style={styles.note}>
              {d.device} · Android {d.android} ·{' '}
              {d.is64bit ? '64-bit' : '32-bit'} · {t('diag.app.version', {v: d.appVersion})}
              {UPDATE_NUMBER != null ? ` · ${t('ota.number', {n: UPDATE_NUMBER})}` : ''}
              {'\n'}
              {t('diag.reported')}
            </Text>

            <Text style={styles.section}>{t('diag.recent.steps')}</Text>
            <Text style={styles.note}>{t('diag.recent.note')}</Text>
            <View style={styles.trail}>
              <Text style={styles.trailText} selectable>
                {events.split('\n').slice(-40).join('\n') ||
                  t('diag.nothing.yet')}
              </Text>
            </View>
            <Pressable onPress={share} style={styles.action}>
              <Ionicons name="share-outline" size={22} color={BRAND.navy} />
              <Text style={styles.actionText}>{t('diag.share.it')}</Text>
            </Pressable>
            </>
            )}
          </>
        )}
        {/* Anything else wrong: tell IT, with a screenshot and this phone's details (ReportProblemScreen). */}
        <Text style={styles.section}>{t('report.section')}</Text>
        <Pressable
          onPress={() => navigation.navigate('ReportProblem')}
          style={styles.action}
          accessibilityRole="button">
          <Ionicons name="chatbox-ellipses-outline" size={22} color={BRAND.navy} />
          <Text style={styles.actionText}>{t('report.problem')}</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: BRAND.navy},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  headerBtn: {padding: 6},
  heading: {color: '#fff', fontSize: 21, fontWeight: '700'},
  body: {flex: 1, backgroundColor: BRAND.bg},
  content: {padding: 14, paddingBottom: 40, gap: 10},
  loading: {marginTop: 40},
  flex: {flex: 1},
  summary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 14,
    borderRadius: 12,
  },
  summaryText: {flex: 1, color: BRAND.text, fontSize: 15, fontWeight: '600'},
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: 12,
    backgroundColor: BRAND.card,
  },
  dot: {width: 12, height: 12, borderRadius: 6},
  title: {color: BRAND.text, fontSize: 15, fontWeight: '600'},
  detail: {color: BRAND.sub, fontSize: 13, marginTop: 2},
  fixBtn: {
    backgroundColor: BRAND.navy,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  fixText: {color: '#fff', fontWeight: '600', fontSize: 13},
  section: {
    color: BRAND.muted,
    fontSize: 13,
    fontWeight: '700',
    marginTop: 12,
    textTransform: 'uppercase',
  },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: 12,
    backgroundColor: BRAND.card,
  },
  actionText: {color: BRAND.navy, fontSize: 15, fontWeight: '600'},
  note: {color: BRAND.sub, fontSize: 13, lineHeight: 19},
  trail: {padding: 12, borderRadius: 12, backgroundColor: '#0b1b33'},
  trailText: {
    color: '#d6e2f2',
    fontSize: 11,
    lineHeight: 16,
    fontFamily: 'monospace',
  },
});
