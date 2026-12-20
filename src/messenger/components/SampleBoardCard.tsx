import React, {useState} from 'react';
import {ActivityIndicator, Alert, Modal, Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {language} from '../i18n';
import {documentText} from '../documents';
import {boardLine, decidedLine, decideSampleBoard, sampleBoardText, type SampleBoardData} from '../sampleBoards';
import type {Message} from '../types';
import {ChatImage} from './ChatImage';
import {FoldButton, FoldedCard, useFold} from './FoldedCard';

// A salesman's sample board request, in the board maker's (Irfan's) chat with Durar Assistant: the board picture
// (tap for full screen), the customer, project, items and note. Prepared is one tap; Reject asks first in a popup,
// with an optional reason. The card changes by itself when ERP saves the decision (the panel republishes it);
// a decided card folds to a line (FoldedCard) and opens with a tap.
export function SampleBoardCard({m, onView}: {m: Message; onView: (m: Message) => void}) {
  const a = m.approval as unknown as SampleBoardData;
  const [open, toggle] = useFold(m.id);
  const lang = language();
  if (a.state !== 'Requested' && !open) {
    const t = sampleBoardText(lang);
    return (
      <FoldedCard
        icon="easel-outline"
        title={t.title}
        number={a.name}
        state={a.state === 'Prepared' ? t.prepared : t.rejected}
        tone={a.state === 'Prepared' ? 'ok' : 'no'}
        line={[boardLine(a, lang), decidedLine(a, lang)].filter(Boolean).join(' · ')}
        rtl={lang === 'ar'}
        hint={documentText(lang).tapToOpen}
        onOpen={toggle}
      />
    );
  }
  return <OpenSampleBoardCard m={m} onView={onView} onFold={a.state !== 'Requested' ? toggle : undefined} />;
}

function OpenSampleBoardCard({m, onView, onFold}: {m: Message; onView: (m: Message) => void; onFold?: () => void}) {
  const a = m.approval as unknown as SampleBoardData;
  const lang = language();
  const t = sampleBoardText(lang);
  const ar = lang === 'ar';
  const dir = ar ? styles.rtlText : null;
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [done, setDone] = useState(false); // decided here: the buttons go until ERP's update redraws the card
  const waiting = a.state === 'Requested';
  const f = m.file;
  const ratio = f?.width && f?.height ? Math.max(0.6, Math.min(1.8, f.width / f.height)) : 1.45;

  async function decide(action: 'Prepared' | 'Rejected') {
    setAsking(false);
    setBusy(true);
    try {
      const got = await decideSampleBoard(a.name, action, reason);
      setDone(true);
      // Decided before (another device, a second maker): say what stands; ERP posts the card again.
      if (got?.already) Alert.alert(t.title, got.status === 'Prepared' ? t.alreadyPrepared : t.alreadyRejected);
    } catch (e: any) {
      Alert.alert(t.notDone, e.message || t.tryAgain);
    } finally {
      setBusy(false);
    }
  }
  const state = waiting ? t.waiting : a.state === 'Prepared' ? t.prepared : t.rejected;
  const decided = decidedLine(a, lang);
  return (
    <View style={[styles.card, ar ? styles.rtl : styles.ltr]}>
      <View style={styles.head}>
        <Ionicons name="easel-outline" size={16} color={BRAND.accent} />
        <Text style={[styles.title, dir]}>{t.title}</Text>
        <Text style={[styles.badge, a.state === 'Prepared' && styles.ok, a.state === 'Rejected' && styles.no]}>{state}</Text>
        {onFold ? <FoldButton onPress={onFold} label={documentText(lang).fold} /> : null}
      </View>
      <Text style={[styles.ref, dir]}>{a.name}</Text>
      <Text style={[styles.line, dir]}>{boardLine(a, lang)}</Text>
      {f ? (
        <Pressable onPress={() => onView(m)} accessibilityRole="imagebutton" accessibilityLabel={t.title}>
          <ChatImage m={m} pick={file => file.url} resizeMode="contain" style={[styles.picture, {aspectRatio: ratio}]} />
        </Pressable>
      ) : null}
      <View style={styles.row}>
        <Text style={[styles.label, dir]}>{t.from}</Text>
        <Text style={[styles.value, dir]}>{a.owner?.name || a.owner?.user}</Text>
      </View>
      {a.note ? (
        <View style={styles.row}>
          <Text style={[styles.label, dir]}>{t.note}</Text>
          <Text style={[styles.value, dir]}>{a.note}</Text>
        </View>
      ) : null}
      <View style={styles.row}>
        <Text style={[styles.label, dir]}>{t.items}</Text>
        <Text style={[styles.value, dir]}>{a.items.map((i, k) => `${k + 1}. ${i.name || i.code} (${i.code})`).join('\n')}</Text>
      </View>
      {decided ? <Text style={[styles.decided, a.state === 'Prepared' ? styles.okText : styles.noText, dir]}>{decided}</Text> : null}
      {a.state === 'Rejected' && a.reason ? <Text style={[styles.value, dir]}>{`${t.reason}: ${a.reason}`}</Text> : null}

      {busy ? (
        <ActivityIndicator color={BRAND.accent} style={styles.busy} />
      ) : waiting && !done ? (
        <View style={styles.actions}>
          <Pressable style={styles.button} onPress={() => decide('Prepared')} accessibilityLabel={t.prepared}>
            <Text style={styles.buttonText}>{t.prepared}</Text>
          </Pressable>
          <Pressable style={[styles.button, styles.reject]} onPress={() => setAsking(true)} accessibilityLabel={t.reject}>
            <Text style={[styles.buttonText, styles.rejectText]}>{t.reject}</Text>
          </Pressable>
        </View>
      ) : null}

      <Modal visible={asking} transparent animationType="fade" onRequestClose={() => setAsking(false)}>
        <View style={styles.backdrop}>
          <View style={[styles.sheet, ar ? styles.rtl : styles.ltr]}>
            <Text style={[styles.sheetTitle, dir]}>{t.askTitle}</Text>
            <Text style={[styles.value, dir]}>{t.askBody}</Text>
            <TextInput
              style={[styles.input, ar ? styles.rtlInput : null]}
              placeholder={t.reasonPlaceholder}
              placeholderTextColor={BRAND.muted}
              value={reason}
              onChangeText={setReason}
              multiline
              maxLength={1000}
            />
            <View style={styles.actions}>
              <Pressable style={styles.plain} onPress={() => setAsking(false)} accessibilityLabel={t.cancel}>
                <Text style={styles.plainText}>{t.cancel}</Text>
              </Pressable>
              <Pressable style={[styles.button, styles.danger]} onPress={() => decide('Rejected')} accessibilityLabel={t.rejectConfirm}>
                <Text style={styles.buttonText}>{t.reject}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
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
    maxWidth: '90%',
    alignSelf: 'center',
    width: '90%',
  },
  ltr: {direction: 'ltr'},
  rtl: {direction: 'rtl'},
  rtlText: {writingDirection: 'rtl', textAlign: 'left'},
  rtlInput: {writingDirection: 'rtl', textAlign: 'right'},
  head: {flexDirection: 'row', alignItems: 'center', gap: 6},
  title: {flex: 1, fontWeight: '700', color: BRAND.text, fontSize: 15},
  badge: {fontSize: 11, color: BRAND.sub, backgroundColor: BRAND.bg, borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2, overflow: 'hidden'},
  ok: {color: '#067647', backgroundColor: '#dcfae6'},
  no: {color: BRAND.danger, backgroundColor: '#fee4e2'},
  okText: {color: '#067647'},
  noText: {color: BRAND.danger},
  ref: {color: BRAND.muted, fontSize: 12, marginTop: 2},
  line: {color: BRAND.text, fontSize: 13, fontWeight: '600', marginTop: 4, marginBottom: 6},
  picture: {width: '100%', borderRadius: 10, backgroundColor: BRAND.bg},
  row: {flexDirection: 'row', gap: 8, marginTop: 6},
  label: {color: BRAND.muted, width: 64, fontSize: 13},
  value: {flex: 1, color: BRAND.text, fontSize: 13},
  decided: {marginTop: 8, fontWeight: '600', fontSize: 13},
  actions: {flexDirection: 'row', gap: 8, marginTop: 10, justifyContent: 'flex-start'},
  button: {backgroundColor: BRAND.accent, borderRadius: 18, paddingHorizontal: 18, paddingVertical: 8},
  buttonText: {color: '#fff', fontWeight: '600'},
  reject: {backgroundColor: 'transparent', borderWidth: 1, borderColor: BRAND.danger},
  rejectText: {color: BRAND.danger},
  danger: {backgroundColor: BRAND.danger},
  plain: {paddingHorizontal: 12, paddingVertical: 8},
  plainText: {color: BRAND.sub},
  busy: {marginTop: 10, alignSelf: 'flex-start'},
  backdrop: {flex: 1, backgroundColor: 'rgba(16,24,40,0.45)', justifyContent: 'center', padding: 24},
  sheet: {backgroundColor: BRAND.card, borderRadius: 14, padding: 16, gap: 6},
  sheetTitle: {fontWeight: '700', color: BRAND.text, fontSize: 16},
  input: {borderWidth: 1, borderColor: BRAND.line, borderRadius: 8, padding: 8, marginTop: 8, minHeight: 70, color: BRAND.text, textAlignVertical: 'top'},
});
