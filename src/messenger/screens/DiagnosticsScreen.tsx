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
import {
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
} from 'expo-audio';
import * as ImagePicker from 'expo-image-picker';
import {SafeAreaView} from 'react-native-safe-area-context';
import {Ionicons} from '@expo/vector-icons';
import type {StackScreenProps} from '@react-navigation/stack';
import {BRAND} from '../config';
import {nativeCalls, type Diagnostics} from '../nativeCalls';
import {thisDevice} from '../device';
import type {MessengerStack} from '../navigation';
import {appName} from '../../appName';
import {dirStyle, mirror, t} from '../i18n';

// "Call check" (the calling settings): everything on this phone that can stop a call
// ringing or connecting, each with a light, why it matters, and a button that fixes it.
// Permissions are asked in the app first; system settings open only when the person taps
// a button, never by themselves. Plus a test ringtone, a test call, and this phone's own
// trail of call steps to share with IT (DmCallsModule.diagnostics / fix). On iPhone,
// only what iOS lets an app read: permissions and whether this phone is registered.

type Level = 'ok' | 'warn' | 'bad';
type Check = {
  key: string;
  title: string;
  detail: string;
  level: Level;
  fixLabel?: string;
};

function checks(d: Diagnostics, registered: boolean): Check[] {
  const loud = d.ringVolumeMax ? d.ringVolume / d.ringVolumeMax : 1;
  return [
    {
      key: 'notifications',
      title: t('diag.notifications'),
      level: d.notifications ? 'ok' : 'bad',
      detail: d.notifications
        ? t('diag.allowed')
        : t('diag.notifications.off'),
      fixLabel: t('diag.turn.on'),
    },
    {
      key: 'callAlerts',
      title: t('diag.call.alerts'),
      level: d.callAlerts ? 'ok' : 'bad',
      detail: d.callAlerts
        ? t('diag.call.alerts.on')
        : t('diag.call.alerts.off'),
      fixLabel: t('diag.open.settings'),
    },
    {
      key: 'push',
      title: t('diag.registered.calls'),
      level: registered ? 'ok' : 'bad',
      detail: registered
        ? t('diag.registered.calls.on')
        : t('diag.not.registered'),
    },
    {
      key: 'ringer',
      title: t('diag.ring.mode'),
      level: d.ringer === 'normal' ? 'ok' : 'bad',
      detail:
        d.ringer === 'normal'
          ? t('diag.ring.normal')
          : d.ringer === 'vibrate'
          ? t('diag.ring.vibrate')
          : t('diag.ring.silent'),
      fixLabel: t('diag.switch.ring'),
    },
    {
      key: 'volume',
      title: t('diag.volume'),
      level:
        d.ringer !== 'normal' || loud === 0 ? 'bad' : loud < 0.5 ? 'warn' : 'ok',
      detail:
        t('diag.volume.level', {v: d.ringVolume, max: d.ringVolumeMax}) +
        (loud < 0.5 ? t('diag.volume.low') : ''),
      fixLabel: t('diag.turn.up'),
    },
    {
      key: 'dnd',
      title: t('diag.dnd'),
      level: d.dnd ? 'warn' : 'ok',
      detail: d.dnd ? t('diag.dnd.on') : t('diag.off'),
      fixLabel: t('diag.open.settings'),
    },
    {
      key: 'fullScreen',
      title: t('diag.full.screen'),
      level: d.fullScreen ? 'ok' : 'bad',
      detail: d.fullScreen
        ? t('diag.full.screen.on')
        : t('diag.full.screen.off'),
      fixLabel: t('diag.allow'),
    },
    {
      key: 'battery',
      title: t('diag.background'),
      level: d.battery ? 'ok' : 'bad',
      detail: d.battery
        ? t('diag.background.on')
        : t('diag.background.off'),
      fixLabel: t('diag.allow'),
    },
    {
      key: 'microphone',
      title: t('diag.microphone'),
      level: d.microphone ? 'ok' : 'bad',
      detail: d.microphone
        ? t('diag.microphone.on')
        : t('diag.microphone.off'),
      fixLabel: t('diag.allow'),
    },
    {
      key: 'camera',
      title: t('diag.camera'),
      level: d.camera ? 'ok' : 'warn',
      detail: d.camera
        ? t('diag.camera.on')
        : t('diag.camera.off'),
      fixLabel: t('diag.allow'),
    },
  ];
}

// iPhone: ring mode, volume and Focus can't be read by an app, so only permissions
// and registration. Fixes ask first, then open the app's page in Settings.
async function iosChecks(): Promise<Check[]> {
  const [notif, mic, cam] = await Promise.all([
    Notifications.getPermissionsAsync().catch(() => null),
    getRecordingPermissionsAsync().catch(() => null),
    ImagePicker.getCameraPermissionsAsync().catch(() => null),
  ]);
  const allowed = !!notif?.granted;
  const ios = notif?.ios;
  return [
    {
      key: 'notifications',
      title: t('diag.notifications'),
      level: allowed ? 'ok' : 'bad',
      detail: allowed
        ? t('diag.allowed')
        : t('diag.notifications.off.ios'),
      fixLabel: t('diag.turn.on'),
    },
    {
      key: 'alerts',
      title: t('diag.banners'),
      level: !allowed || ios?.allowsAlert !== false ? 'ok' : 'warn',
      detail:
        allowed && ios?.allowsAlert === false
          ? t('diag.banners.off')
          : t('diag.banners.on'),
      fixLabel: t('diag.open.settings'),
    },
    {
      key: 'sounds',
      title: t('diag.sounds'),
      level: !allowed || ios?.allowsSound !== false ? 'ok' : 'warn',
      detail:
        allowed && ios?.allowsSound === false
          ? t('diag.sounds.off')
          : t('diag.on'),
      fixLabel: t('diag.open.settings'),
    },
    {
      key: 'calls',
      title: t('diag.registered.calls'),
      level: thisDevice.has('voip') ? 'ok' : 'bad',
      detail: thisDevice.has('voip')
        ? t('diag.voip.on')
        : t('diag.not.registered.ios'),
    },
    {
      key: 'messages',
      title: t('diag.registered.messages'),
      level: thisDevice.has('expo') ? 'ok' : 'bad',
      detail: thisDevice.has('expo')
        ? t('diag.registered.messages.on')
        : t('diag.not.registered'),
    },
    {
      key: 'microphone',
      title: t('diag.microphone'),
      level: mic?.granted ? 'ok' : 'bad',
      detail: mic?.granted
        ? t('diag.microphone.on')
        : t('diag.microphone.off'),
      fixLabel: t('diag.allow'),
    },
    {
      key: 'camera',
      title: t('diag.camera'),
      level: cam?.granted ? 'ok' : 'warn',
      detail: cam?.granted
        ? t('diag.camera.on')
        : t('diag.camera.off'),
      fixLabel: t('diag.allow'),
    },
  ];
}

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
  }, []);

  // Back from a settings page: check again.
  useEffect(() => {
    refresh();
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') refresh();
    });
    return () => sub.remove();
  }, [refresh]);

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
      message: `${appName()} call check\n${d?.device} · Android ${d?.android} · app ${d?.appVersion}\n\n${events}`,
    }).catch(() => {});

  const list = IOS
    ? iosList ?? []
    : d
    ? checks(d, thisDevice.tokens().length > 0)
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
          <Text style={styles.note}>{t('diag.needs.update')}</Text>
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
