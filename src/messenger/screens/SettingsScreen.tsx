import React, {useEffect, useMemo, useState} from 'react';
import {Platform, Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {Ionicons} from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import type {StackScreenProps} from '@react-navigation/stack';
import {BRAND} from '../config';
import {fileSize, personOf} from '../format';
import {useMessenger} from '../store';
import {useChatSession} from '../session';
import {dirStyle, flipIcon, mirror, t, type StringKey} from '../i18n';
import {Avatar} from '../components/Avatar';
import {useToast} from '../components/Toast';
import {scaled, setTextSize, TEXT_SIZES, useTextSize, type TextSize} from '../textSize';
import {storageUsage, type StorageUsage} from '../storageUsage';
import {aboutApp, aboutText} from '../about';
import {brandCheck, thisPhone} from '../batteryGuide';
import {chooseLanguage, confirmSignOut, languageName, openNotificationSettings} from '../settingsActions';
import type {MessengerStack} from '../navigation';

// Messenger's settings, from the chat list's ⋮ menu: notifications (the phone's settings, and
// on Android the background settings guide), language, the size of the text in chats, what
// Messenger keeps on the phone (read only), the account signed in, which app and update this
// is, and the call check and problem report. Every choice here already existed elsewhere
// except the text size; nothing changes by itself.

const IOS = Platform.OS === 'ios';
const SIZE_LABELS: Record<TextSize, StringKey> = {
  small: 'settings.text.small',
  normal: 'settings.text.normal',
  large: 'settings.text.large',
};
// "Report a problem" is another screen (route ReportProblem); the link shows once it is there.
const REPORT_ROUTE = 'ReportProblem';

export function SettingsScreen({navigation}: StackScreenProps<MessengerStack, 'Settings'>) {
  const {messenger} = useMessenger();
  const {signOut} = useChatSession();
  const size = useTextSize();
  const [toastView, toast] = useToast();
  const phone = useMemo(() => thisPhone(), []);
  const about = useMemo(() => aboutApp(), []);
  const [usage, setUsage] = useState<StorageUsage | null>(null);
  // This brand's background steps: done or not (the guide's own record), again on coming back.
  const [stepsDone, setStepsDone] = useState<boolean | null>(null);
  useEffect(() => {
    if (!phone) return;
    const check = () =>
      brandCheck(phone).then(
        c => setStepsDone(c ? c.level === 'ok' : null),
        () => {},
      );
    check();
    return navigation.addListener('focus', check);
  }, [navigation, phone]);
  useEffect(() => {
    let live = true;
    storageUsage(messenger.savedUsage).then(
      u => live && setUsage(u),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [messenger]);

  const me = messenger.state.me ?? personOf(messenger.people, messenger.me);
  const hasReport = !!navigation.getState?.()?.routeNames?.includes(REPORT_ROUTE as never);
  const counting = t('settings.storage.counting');

  return (
    <SafeAreaView style={[styles.root, dirStyle()]} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <Pressable onPress={() => navigation.goBack()} style={styles.headerBtn} accessibilityLabel={t('back')}>
          <Ionicons name="arrow-back" size={23} color="#fff" style={mirror()} />
        </Pressable>
        <Text style={styles.heading}>{t('settings.title')}</Text>
      </View>
      <ScrollView style={styles.body} contentContainerStyle={styles.content}>
        <Section title={t('settings.notifications')}>
          <Row
            icon="notifications-outline"
            title={t('settings.notif.system')}
            sub={t('settings.notif.system.sub')}
            onPress={() => void openNotificationSettings()}
          />
          {!IOS ? (
            <Row
              icon="battery-half-outline"
              title={phone ? t('bg.check.title', {brand: phone.label}) : t('settings.background')}
              sub={stepsDone ? t('bg.check.done') : t('settings.background.sub')}
              onPress={() => navigation.navigate('BatteryGuide')}
            />
          ) : null}
        </Section>

        <Section title={t('language.title')}>
          <Row icon="language-outline" title={t('language.title')} value={languageName()} onPress={chooseLanguage} />
        </Section>

        <Section title={t('settings.text.size')}>
          <View style={styles.card}>
            <View style={styles.sizes} accessibilityRole="radiogroup">
              {TEXT_SIZES.map(s => (
                <Pressable
                  key={s}
                  onPress={() => void setTextSize(s)}
                  style={[styles.size, size === s && styles.sizeOn]}
                  accessibilityRole="radio"
                  accessibilityState={{selected: size === s}}>
                  <Text style={[styles.sizeText, {fontSize: scaled(15, s)}, size === s && styles.sizeTextOn]}>
                    {t(SIZE_LABELS[s])}
                  </Text>
                </Pressable>
              ))}
            </View>
            <View style={styles.preview}>
              <Text style={[styles.previewText, {fontSize: scaled(15.5, size), lineHeight: scaled(21, size)}]}>
                {t('settings.text.preview')}
              </Text>
            </View>
          </View>
        </Section>

        <Section title={t('settings.storage')}>
          <View style={styles.card}>
            <Line
              title={t('settings.storage.chats')}
              sub={usage?.chats.count ? t('settings.storage.chats.sub', {n: usage.chats.count}) : undefined}
              value={usage ? fileSize(usage.chats.bytes) : counting}
            />
            <Line
              title={t('settings.storage.media')}
              sub={t('settings.storage.media.sub')}
              value={usage ? `${usage.media.partial ? '> ' : ''}${fileSize(usage.media.bytes)}` : counting}
            />
            {usage?.waiting ? <Line title={t('settings.storage.waiting')} value={fileSize(usage.waiting)} /> : null}
            {usage?.stickers ? <Line title={t('settings.storage.stickers')} value={fileSize(usage.stickers)} /> : null}
          </View>
          <Text style={styles.note}>{t('settings.storage.note')}</Text>
        </Section>

        <Section title={t('settings.account')}>
          <View style={[styles.card, styles.account]}>
            <Avatar person={me} />
            <View style={styles.flex}>
              <Text style={styles.title} numberOfLines={1}>
                {me.name || messenger.me}
              </Text>
              <Text style={styles.sub} numberOfLines={1}>
                {[me.designation, messenger.me].filter(Boolean).join(' · ')}
              </Text>
            </View>
          </View>
          <Row
            icon="log-out-outline"
            title={t('sign.out.messenger')}
            danger
            onPress={() => confirmSignOut(messenger.pendingCount(), signOut)}
          />
        </Section>

        <Section title={t('settings.about')}>
          <View style={styles.card}>
            <Line title={t('settings.version')} value={`${about.version || '?'} (${about.build || '?'})`} />
            {about.updateNumber !== null ? (
              <Line title={t('settings.update.number')} value={String(about.updateNumber)} />
            ) : null}
            <Line
              title={t('settings.update.id')}
              value={about.updateId ? about.updateId.slice(0, 8) : t('settings.update.builtin')}
            />
            {about.runtime ? <Line title={t('settings.runtime')} value={about.runtime} /> : null}
          </View>
          <Row
            icon="copy-outline"
            title={t('settings.copy.about')}
            onPress={() => {
              void Clipboard.setStringAsync(aboutText(about, Platform.OS));
              toast(t('settings.copied'));
            }}
          />
        </Section>

        <Section title={t('settings.help')}>
          <Row
            icon="pulse-outline"
            title={t('call.check')}
            sub={t('settings.call.check.sub')}
            onPress={() => navigation.navigate('Diagnostics')}
          />
          {hasReport ? (
            <Row
              icon="chatbox-ellipses-outline"
              title={t('settings.report')}
              sub={t('settings.report.sub')}
              onPress={() => (navigation as {navigate: (route: string) => void}).navigate(REPORT_ROUTE)}
            />
          ) : null}
        </Section>
      </ScrollView>
      {toastView}
    </SafeAreaView>
  );
}

function Section({title, children}: {title: string; children: React.ReactNode}) {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle} accessibilityRole="header">
        {title}
      </Text>
      {children}
    </View>
  );
}

// A row that opens something: an icon, a title (and a line under it or a value), a chevron.
function Row({
  icon,
  title,
  sub,
  value,
  danger,
  onPress,
}: {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  title: string;
  sub?: string;
  value?: string;
  danger?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={({pressed}) => [styles.card, styles.row, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityLabel={value ? `${title}: ${value}` : title}>
      <Ionicons name={icon} size={22} color={danger ? BRAND.danger : BRAND.navy} />
      <View style={styles.flex}>
        <Text style={[styles.title, danger && {color: BRAND.danger}]}>{title}</Text>
        {sub ? <Text style={styles.sub}>{sub}</Text> : null}
      </View>
      {value ? <Text style={styles.value}>{value}</Text> : null}
      {danger ? null : <Ionicons name={flipIcon('chevron-forward')} size={18} color={BRAND.muted} />}
    </Pressable>
  );
}

// A line of facts inside a card: a name, maybe a line under it, and its value.
function Line({title, sub, value}: {title: string; sub?: string; value: string}) {
  return (
    <View style={styles.line} accessible accessibilityLabel={`${title}: ${value}`}>
      <View style={styles.flex}>
        <Text style={styles.title}>{title}</Text>
        {sub ? <Text style={styles.sub}>{sub}</Text> : null}
      </View>
      <Text style={styles.value} selectable>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: BRAND.navy},
  header: {flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 12},
  headerBtn: {padding: 6},
  heading: {color: '#fff', fontSize: 21, fontWeight: '700'},
  body: {flex: 1, backgroundColor: BRAND.bg},
  content: {padding: 14, paddingBottom: 40, gap: 6},
  section: {gap: 8, marginBottom: 10},
  sectionTitle: {color: BRAND.muted, fontSize: 13, fontWeight: '700', marginTop: 6, textTransform: 'uppercase'},
  card: {borderRadius: 12, backgroundColor: BRAND.card, overflow: 'hidden'},
  row: {flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14},
  pressed: {backgroundColor: BRAND.line},
  flex: {flex: 1},
  title: {color: BRAND.text, fontSize: 15, fontWeight: '600'},
  sub: {color: BRAND.sub, fontSize: 13, marginTop: 2},
  value: {color: BRAND.sub, fontSize: 14},
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: BRAND.line,
  },
  note: {color: BRAND.sub, fontSize: 13, lineHeight: 19},
  account: {flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14},
  sizes: {flexDirection: 'row', gap: 8, padding: 12},
  size: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: BRAND.line,
  },
  sizeOn: {backgroundColor: BRAND.accentSoft, borderColor: BRAND.accent},
  sizeText: {color: BRAND.text},
  sizeTextOn: {color: BRAND.accent, fontWeight: '700'},
  preview: {backgroundColor: BRAND.chat, padding: 12},
  previewText: {
    alignSelf: 'flex-start',
    maxWidth: '85%',
    color: BRAND.text,
    backgroundColor: BRAND.theirs,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
    overflow: 'hidden',
  },
});
