import React, {useCallback, useEffect, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {backgroundPermission, requestBackgroundPermission} from '../autoStatus';
import {BRAND} from '../config';
import {dirStyle, t, type StringKey} from '../i18n';

// The automatic status policy screen (design: auto-status Consent). It explains what is tracked
// (only check-in to check-out, only office and home zones, the manager sees status changes and not
// a map), then asks for "Allow all the time" / "Always". Permissions are asked only after the person
// taps Accept. Consent goes to the panel only once the phone can geofence in the background, so the
// panel never counts on a phone that can't report.

type Perm = 'granted' | 'foreground-only' | 'denied';
type Props = {
  visible: boolean;
  // Already agreed, but the phone took the permission back: open straight on the Settings step.
  fixPermission?: boolean;
  onClose: () => void;
  // Sends the consent to the panel (useStaffStatus().consent(true)).
  onAccept: () => Promise<unknown>;
};

type Icon = React.ComponentProps<typeof Ionicons>['name'];
const POINTS: {icon: Icon; bg: string; fg: string; title: StringKey; body: StringKey}[] = [
  {icon: 'time-outline', bg: '#dce6fd', fg: '#163da4', title: 'sa.c.hours.title', body: 'sa.c.hours.body'},
  {icon: 'home-outline', bg: '#d1fadf', fg: '#05603a', title: 'sa.c.zones.title', body: 'sa.c.zones.body'},
  {icon: 'people-outline', bg: '#ebe9fe', fg: '#4a1fb8', title: 'sa.c.people.title', body: 'sa.c.people.body'},
];

export function AutoStatusConsent({visible, fixPermission, onClose, onAccept}: Props) {
  const insets = useSafeAreaInsets();
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  // null while explaining; otherwise the permission is still missing and the help step shows.
  const [perm, setPerm] = useState<Perm | null>(null);
  const [stillMissing, setStillMissing] = useState(false);
  const ios = Platform.OS === 'ios';

  useEffect(() => {
    if (!visible) {
      setAgreed(false);
      setPerm(null);
      setStillMissing(false);
      setBusy(false);
      return;
    }
    if (!fixPermission) return;
    let alive = true;
    backgroundPermission()
      .then(got => alive && setPerm(got === 'granted' ? null : got))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [visible, fixPermission]);

  const finish = useCallback(async () => {
    try {
      await onAccept();
      onClose();
    } catch (error: any) {
      Alert.alert(t('sa.c.failed'), String(error?.message || error));
    }
  }, [onAccept, onClose]);

  const accept = useCallback(async () => {
    if (busy || !agreed) return;
    setBusy(true);
    try {
      const got = await requestBackgroundPermission();
      if (got === 'granted') await finish();
      else setPerm(got);
    } catch (error: any) {
      Alert.alert(t('sa.c.failed'), String(error?.message || error));
    } finally {
      setBusy(false);
    }
  }, [agreed, busy, finish]);

  // Back from Settings (or "I've done it"): read the permission again, no prompt.
  const recheck = useCallback(
    async (fromButton: boolean) => {
      if (busy) return;
      setBusy(true);
      try {
        const got = await backgroundPermission();
        if (got === 'granted') await finish();
        else {
          setPerm(got);
          if (fromButton) setStillMissing(true);
        }
      } catch {
        // Couldn't read it: the person can try again.
      } finally {
        setBusy(false);
      }
    },
    [busy, finish],
  );
  useEffect(() => {
    if (!visible || !perm) return;
    const sub = AppState.addEventListener('change', s => s === 'active' && recheck(false));
    return () => sub.remove();
  }, [perm, recheck, visible]);

  const allowName = t(ios ? 'sa.c.allow.ios' : 'sa.c.allow.android');

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.screen, dirStyle()]}>
        <View style={[styles.head, {paddingTop: 28 + insets.top}]}>
          <View style={styles.headIcon}>
            <Ionicons name="location-outline" size={28} color="#fff" />
          </View>
          <Text style={styles.title}>{t('sa.c.title')}</Text>
          <Text style={styles.intro}>{t('sa.c.intro')}</Text>
        </View>
        <ScrollView contentContainerStyle={styles.body}>
          {perm ? (
            <View style={styles.box}>
              <Text style={styles.boxTitle}>{t('sa.c.perm.title')}</Text>
              <Text style={styles.boxText}>
                {t(perm === 'denied' ? 'sa.c.perm.denied' : ios ? 'sa.c.perm.ios' : 'sa.c.perm.android')}
              </Text>
              {stillMissing ? <Text style={styles.warn}>{t('sa.c.still.missing')}</Text> : null}
            </View>
          ) : (
            <>
              {POINTS.map(p => (
                <View key={p.title} style={[styles.point, dirStyle()]}>
                  <View style={[styles.pointIcon, {backgroundColor: p.bg}]}>
                    <Ionicons name={p.icon} size={18} color={p.fg} />
                  </View>
                  <View style={styles.flex}>
                    <Text style={styles.pointTitle}>{t(p.title)}</Text>
                    <Text style={styles.pointBody}>{t(p.body)}</Text>
                  </View>
                </View>
              ))}
              <View style={styles.box}>
                <Text style={styles.boxTitle}>{t('sa.c.next')}</Text>
                <View style={[styles.option, dirStyle()]}>
                  <View style={styles.radio} />
                  <Text style={styles.optionText}>{allowName}</Text>
                </View>
                <Text style={styles.boxText}>{t(ios ? 'sa.c.allow.why.ios' : 'sa.c.allow.why.android')}</Text>
              </View>
              <Pressable
                onPress={() => setAgreed(a => !a)}
                style={[styles.agree, dirStyle()]}
                accessibilityRole="checkbox"
                accessibilityState={{checked: agreed}}
                testID="sa-agree">
                <Ionicons name={agreed ? 'checkbox' : 'square-outline'} size={22} color={BRAND.accent} />
                <Text style={styles.agreeText}>{t('sa.c.agree')}</Text>
              </Pressable>
            </>
          )}
        </ScrollView>
        <View style={[styles.foot, {paddingBottom: 26 + insets.bottom}]}>
          {perm ? (
            <>
              <Pressable
                onPress={() => Linking.openSettings().catch(() => {})}
                style={styles.primary}
                accessibilityRole="button">
                <Text style={styles.primaryText}>{t('sa.c.open.settings')}</Text>
              </Pressable>
              <Pressable onPress={() => recheck(true)} disabled={busy} style={styles.secondary} accessibilityRole="button">
                {busy ? <ActivityIndicator color={BRAND.accent} /> : <Text style={styles.secondaryText}>{t('sa.c.check.again')}</Text>}
              </Pressable>
            </>
          ) : (
            <Pressable
              onPress={accept}
              disabled={busy || !agreed}
              style={[styles.primary, !agreed && styles.disabled]}
              accessibilityRole="button"
              accessibilityState={{disabled: busy || !agreed}}>
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>{t('sa.c.accept')}</Text>}
            </Pressable>
          )}
          <Pressable onPress={onClose} style={styles.secondary} accessibilityRole="button">
            <Text style={styles.secondaryText}>{t('sa.c.not.now')}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: {flex: 1, backgroundColor: '#fff'},
  flex: {flex: 1, minWidth: 0},
  head: {backgroundColor: BRAND.navy, paddingHorizontal: 22, paddingBottom: 24},
  headIcon: {
    width: 52,
    height: 52,
    borderRadius: 16,
    backgroundColor: 'rgba(255,255,255,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  title: {color: '#fff', fontSize: 24, fontWeight: '800', lineHeight: 29},
  intro: {color: '#fff', fontSize: 14.5, lineHeight: 21, opacity: 0.88, marginTop: 8},
  body: {paddingTop: 20, paddingHorizontal: 22, gap: 14},
  point: {flexDirection: 'row', gap: 12},
  pointIcon: {width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center'},
  pointTitle: {fontSize: 15, fontWeight: '700', color: BRAND.text},
  pointBody: {fontSize: 13.5, lineHeight: 19, color: BRAND.sub},
  box: {marginTop: 4, padding: 14, borderRadius: 14, backgroundColor: BRAND.bg},
  boxTitle: {fontSize: 13, fontWeight: '800', color: '#344054', marginBottom: 6},
  boxText: {fontSize: 12.5, lineHeight: 18, color: BRAND.sub, marginTop: 6},
  warn: {fontSize: 12.5, lineHeight: 18, color: BRAND.danger, marginTop: 8},
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#d0d5dd',
  },
  radio: {width: 18, height: 18, borderRadius: 9, borderWidth: 6, borderColor: BRAND.accent},
  optionText: {fontSize: 14, fontWeight: '700', color: BRAND.text},
  agree: {flexDirection: 'row', gap: 10, alignItems: 'flex-start', paddingVertical: 4},
  agreeText: {flex: 1, fontSize: 14, lineHeight: 20, color: BRAND.text},
  foot: {paddingTop: 16, paddingHorizontal: 22, gap: 8},
  primary: {height: 52, borderRadius: 14, backgroundColor: BRAND.accent, alignItems: 'center', justifyContent: 'center'},
  primaryText: {color: '#fff', fontSize: 16, fontWeight: '800'},
  disabled: {opacity: 0.5},
  secondary: {height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center'},
  secondaryText: {color: '#344054', fontSize: 14.5, fontWeight: '700'},
});
