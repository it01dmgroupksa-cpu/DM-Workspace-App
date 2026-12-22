import React, {useState} from 'react';
import {ActivityIndicator, Alert, Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {acknowledgeSignal, answerSignal, canAnswerSignal, signalLines, signalState, signalText, type SignalApproval} from '../signals';
import {language} from '../i18n';
import type {Message} from '../types';

// A CEO signal given to someone: the signal, the CEO's note and its state. The person it was
// sent to writes what they did (or their justification) and presses Actioned / Send
// justification; the card updates by itself when ERP saves it (the panel republishes it).
export function SignalCard({m, me}: {m: Message; me: string}) {
  const card = m.approval as unknown as SignalApproval;
  // shown at once; the panel's own update of the card follows
  const [acked, setAcked] = useState('');
  const a = acked && !card.ackOn ? {...card, ackOn: acked} : card;
  const lang = language();
  const t = signalText(lang);
  const ar = lang === 'ar';
  const [busy, setBusy] = useState(false);
  const [writing, setWriting] = useState(false);
  const [note, setNote] = useState('');
  const state = signalState(a, lang);
  const justify = a.mode === 'justify';
  const dir = ar ? styles.rtlText : null;

  async function send() {
    if (note.trim().length < 10) {
      Alert.alert(t.notDone, t.tooShort);
      return;
    }
    setBusy(true);
    try {
      await answerSignal(a, note);
      setWriting(false);
    } catch (e: any) {
      Alert.alert(t.notDone, e.message || t.tryAgain);
    } finally {
      setBusy(false);
    }
  }
  async function acknowledge() {
    setBusy(true);
    try {
      const saved = await acknowledgeSignal(a);
      setAcked(saved?.ack_on || ' ');
    } catch (e: any) {
      Alert.alert(t.notDone, e.message || t.tryAgain);
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={[styles.card, ar ? styles.rtl : styles.ltr]}>
      <View style={styles.head}>
        <Ionicons name="alert-circle-outline" size={16} color={BRAND.accent} />
        <Text style={[styles.kind, dir]}>{t.kinds[a.kind] || a.kind}</Text>
        <Text style={[styles.badge, state.tone === 'ok' && styles.ok, state.tone === 'no' && styles.no]}>{state.label}</Text>
      </View>
      <Text style={[styles.title, dir]}>{a.title}</Text>
      {a.note ? <Text style={[styles.note, dir]}>{a.note}</Text> : null}
      {signalLines(a, lang).map(([label, value]) => (
        <View key={label} style={styles.row}>
          <Text style={[styles.label, dir]}>{label}</Text>
          <Text selectable style={[styles.value, dir]}>{value}</Text>
        </View>
      ))}
      {!canAnswerSignal(a, me) ? null : busy ? (
        <ActivityIndicator color={BRAND.accent} style={styles.busy} />
      ) : writing ? (
        <View>
          <TextInput
            style={[styles.input, ar ? styles.rtlInput : null]}
            placeholder={justify ? t.askJustify : t.askDone}
            value={note}
            onChangeText={setNote}
            multiline
            maxLength={1500}
            autoFocus
          />
          <View style={styles.actions}>
            <Pressable style={styles.button} onPress={send} accessibilityLabel={t.send}>
              <Text style={styles.buttonText}>{t.send}</Text>
            </Pressable>
            <Pressable style={styles.plain} onPress={() => setWriting(false)}>
              <Text style={styles.plainText}>{t.cancel}</Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <View style={styles.actions}>
          {a.ackOn ? null : (
            <Pressable style={styles.outline} onPress={acknowledge} accessibilityLabel={t.ackButton}>
              <Text style={styles.outlineText}>{t.ackButton}</Text>
            </Pressable>
          )}
          <Pressable style={styles.button} onPress={() => setWriting(true)} accessibilityLabel={justify ? t.justifyButton : t.actionedButton}>
            <Text style={styles.buttonText}>{justify ? t.justifyButton : t.actionedButton}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: BRAND.card,
    borderColor: BRAND.accent,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    marginVertical: 4,
    marginHorizontal: 10,
    alignSelf: 'center',
    width: '90%',
  },
  ltr: {direction: 'ltr'},
  rtl: {direction: 'rtl'},
  rtlText: {writingDirection: 'rtl', textAlign: 'left'},
  rtlInput: {writingDirection: 'rtl', textAlign: 'right'},
  head: {flexDirection: 'row', alignItems: 'center', gap: 6},
  kind: {flex: 1, fontWeight: '700', color: BRAND.text, fontSize: 14},
  badge: {fontSize: 11, color: BRAND.sub, backgroundColor: BRAND.bg, borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2, overflow: 'hidden'},
  ok: {color: '#067647', backgroundColor: '#dcfae6'},
  no: {color: BRAND.danger, backgroundColor: '#fee4e2'},
  title: {color: BRAND.text, fontWeight: '600', fontSize: 14, marginTop: 4},
  note: {color: BRAND.text, fontSize: 13, marginTop: 6, padding: 8, borderRadius: 6, backgroundColor: BRAND.bg, borderStartWidth: 3, borderStartColor: BRAND.accent},
  row: {flexDirection: 'row', gap: 8, marginTop: 4},
  label: {color: BRAND.muted, width: 84, fontSize: 13},
  value: {flex: 1, color: BRAND.text, fontSize: 13},
  actions: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10},
  button: {backgroundColor: BRAND.accent, borderRadius: 18, paddingHorizontal: 18, paddingVertical: 8},
  buttonText: {color: '#fff', fontWeight: '600'},
  outline: {borderWidth: 1, borderColor: BRAND.accent, borderRadius: 18, paddingHorizontal: 18, paddingVertical: 7},
  outlineText: {color: BRAND.accent, fontWeight: '600'},
  plain: {paddingHorizontal: 12, paddingVertical: 8},
  plainText: {color: BRAND.sub},
  input: {borderWidth: 1, borderColor: BRAND.line, borderRadius: 8, padding: 8, marginTop: 10, minHeight: 60, color: BRAND.text},
  busy: {marginTop: 10, alignSelf: 'flex-start'},
});
