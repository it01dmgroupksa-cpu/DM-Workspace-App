import React, {useState} from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {Ionicons} from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import type {StackScreenProps} from '@react-navigation/stack';
import {BRAND} from '../config';
import type {MessengerStack} from '../navigation';
import {useMaybeMessenger} from '../store';
import {dirStyle, fieldAlign, mirror, t, type StringKey} from '../i18n';
import {
  collectDiagnostics,
  sendProblemReport,
  SCREENSHOT_MAX_CHARS,
  TEXT_MAX,
  type ReportResult,
  type Screenshot,
} from '../problemReport';

// "Report a problem": the person says what went wrong, can add a screenshot from the gallery, and the app sends
// it to IT with what it knows about itself (problemReport.ts). Reached from the call check (DiagnosticsScreen);
// the Settings screen links to it too (route "ReportProblem").

const FAILED: Record<Exclude<ReportResult, 'sent'>, StringKey> = {
  offline: 'report.failed.offline',
  unsupported: 'report.failed.unsupported',
  busy: 'report.failed.busy',
  signedOut: 'report.failed.signed.out',
  refused: 'report.failed.refused',
  tooLarge: 'report.failed.too.large',
};

export function ReportProblemScreen({
  navigation,
}: StackScreenProps<MessengerStack, 'ReportProblem'>) {
  const messenger = useMaybeMessenger();
  const [text, setText] = useState('');
  const [shot, setShot] = useState<(Screenshot & {uri: string}) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);

  const pick = async () => {
    setError('');
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 0.6,
        base64: true,
        allowsEditing: false,
      });
      if (result.canceled || !result.assets?.[0]?.base64) return;
      const a = result.assets[0];
      if (a.base64!.length > SCREENSHOT_MAX_CHARS) return setError(t('report.failed.too.large'));
      setShot({uri: a.uri, base64: a.base64!, mime: a.mimeType || 'image/jpeg'});
    } catch {
      setError(t('report.picture.failed'));
    }
  };

  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      const state = messenger?.state;
      const diagnostics = await collectDiagnostics({
        messengerReady: state?.ready ?? null,
        messengerError: state?.error || null,
        connection: (state as {connection?: string} | undefined)?.connection ?? null,
        chats: messenger ? messenger.convs.size : null,
      });
      const result = await sendProblemReport({
        text,
        screenshot: shot ? {base64: shot.base64, mime: shot.mime} : null,
        diagnostics,
      });
      if (result === 'sent') setSent(true);
      else setError(t(FAILED[result]));
    } catch {
      setError(t('report.failed.offline'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={[styles.root, dirStyle()]} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <Pressable
          onPress={() => navigation.goBack()}
          style={styles.headerBtn}
          accessibilityLabel={t('back')}>
          <Ionicons name="arrow-back" size={23} color="#fff" style={mirror()} />
        </Pressable>
        <Text style={styles.heading}>{t('report.problem')}</Text>
      </View>
      <ScrollView style={styles.body} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {sent ? (
          <View style={styles.done}>
            <Ionicons name="checkmark-circle" size={48} color="#16a34a" />
            <Text style={styles.doneText}>{t('report.sent')}</Text>
            <Pressable onPress={() => navigation.goBack()} style={styles.primary} accessibilityRole="button">
              <Text style={styles.primaryText}>{t('report.done')}</Text>
            </Pressable>
          </View>
        ) : (
          <>
            <Text style={styles.note}>{t('report.intro')}</Text>
            <TextInput
              style={[styles.input, fieldAlign(text)]}
              value={text}
              onChangeText={v => setText(v.slice(0, TEXT_MAX))}
              placeholder={t('report.placeholder')}
              placeholderTextColor={BRAND.muted}
              multiline
              textAlignVertical="top"
              maxLength={TEXT_MAX}
              editable={!busy}
              accessibilityLabel={t('report.problem')}
            />
            {shot ? (
              <View style={styles.shotRow}>
                <Image source={{uri: shot.uri}} style={styles.shot} resizeMode="cover" />
                <Pressable
                  onPress={() => setShot(null)}
                  style={styles.action}
                  disabled={busy}
                  accessibilityLabel={t('report.remove.picture')}>
                  <Ionicons name="close-circle-outline" size={22} color={BRAND.navy} />
                  <Text style={styles.actionText}>{t('report.remove.picture')}</Text>
                </Pressable>
              </View>
            ) : (
              <Pressable onPress={() => void pick()} style={styles.action} disabled={busy} accessibilityRole="button">
                <Ionicons name="image-outline" size={22} color={BRAND.navy} />
                <Text style={styles.actionText}>{t('report.add.picture')}</Text>
              </Pressable>
            )}
            <Text style={styles.note}>{t('report.attached')}</Text>
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <Pressable
              onPress={() => void send()}
              style={[styles.primary, (!text.trim() || busy) && styles.disabled]}
              disabled={!text.trim() || busy}
              accessibilityRole="button">
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryText}>{t('report.send')}</Text>}
            </Pressable>
          </>
        )}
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
  content: {padding: 14, paddingBottom: 40, gap: 12},
  note: {color: BRAND.sub, fontSize: 13, lineHeight: 19},
  input: {
    minHeight: 140,
    borderRadius: 12,
    backgroundColor: BRAND.card,
    padding: 12,
    fontSize: 15,
    color: BRAND.text,
    borderWidth: 1,
    borderColor: BRAND.line,
  },
  action: {flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 12, backgroundColor: BRAND.card},
  actionText: {color: BRAND.navy, fontSize: 15, fontWeight: '600'},
  shotRow: {flexDirection: 'row', alignItems: 'center', gap: 12},
  shot: {width: 72, height: 128, borderRadius: 8, backgroundColor: BRAND.line},
  error: {color: BRAND.danger, fontSize: 14},
  primary: {backgroundColor: BRAND.navy, borderRadius: 12, paddingVertical: 14, alignItems: 'center'},
  primaryText: {color: '#fff', fontSize: 16, fontWeight: '700'},
  disabled: {opacity: 0.5},
  done: {alignItems: 'center', gap: 16, paddingTop: 40},
  doneText: {color: BRAND.text, fontSize: 16, textAlign: 'center', lineHeight: 23},
});
