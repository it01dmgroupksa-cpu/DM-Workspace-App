import React, {useState} from 'react';
import {ActivityIndicator, Alert, Modal, Pressable, SafeAreaView, StyleSheet, Text, TextInput, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {dirStyle, fieldAlign, language, t} from '../i18n';
import {documentText} from '../documents';
import {dropErpPdf, loadErpPdfViewer} from '../downloads';
import {logError} from '../errorLog';
import {checkText, docName, periodText, reviewStatement, statementPdfUrl, type StatementCardData} from '../statements';
import type {Message} from '../types';
import {FoldButton, FoldedCard, useFold} from './FoldedCard';
import {Pdf} from './MediaViewer';

// A statement (SOA) request in the reviewer's chat with the Statements bot: Open PDF, Approve, Reject, Re-check. ERP
// decides (soa_api, as the person pressing); the card changes when the panel republishes it. A decided one folds.
export function StatementCard({m}: {m: Message}) {
  const a = m.approval as unknown as StatementCardData;
  const [open, toggle] = useFold(m.id);
  const waiting = a.state === 'Needs Review' || a.state === 'Failed';
  if (waiting || open) return <OpenCard a={a} waiting={waiting} onFold={waiting ? undefined : toggle} />;
  const rejected = a.state === 'Rejected';
  return (
    <FoldedCard
      icon="receipt-outline"
      title={docName(a.documentType)}
      number={a.name}
      state={t(rejected ? 'soa.state.rejected' : 'soa.state.approved')}
      tone={rejected ? 'no' : 'ok'}
      line={[a.customerName || a.customer, a.requester.name, a.decidedOn.slice(0, 16)].filter(Boolean).join(' · ')}
      rtl={language() === 'ar'}
      hint={documentText(language()).tapToOpen}
      onOpen={toggle}
    />
  );
}

type Op = 'pdf' | 'approve' | 'reject' | 'recheck';
function OpenCard({a, waiting, onFold}: {a: StatementCardData; waiting: boolean; onFold?: () => void}) {
  const [busy, setBusy] = useState<Op | null>(null);
  const [done, setDone] = useState(false); // decided here: the buttons go until the card is redrawn
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [pdf, setPdf] = useState<{html: string; baseUrl: string} | null>(null);
  const rejected = a.state === 'Rejected';
  const failed = a.state === 'Failed';
  const check = failed ? null : checkText(a);

  async function openPdf() {
    const url = await statementPdfUrl(a.name);
    let page = await loadErpPdfViewer(url, a.name, language());
    if (!page) page = await loadErpPdfViewer(url, a.name, language());
    if (!page) throw new Error(t('soa.pdf.failed'));
    setPdf(page);
  }
  async function run(op: Op) {
    if (busy) return;
    setAsking(false);
    setBusy(op);
    try {
      if (op === 'pdf') await openPdf();
      else {
        const r = await reviewStatement(a.name, op, op === 'reject' ? reason : '');
        if (op !== 'recheck') setDone(true);
        else if (r.status === 'Failed') Alert.alert(t('soa.recheck'), t('soa.recheck.failed'));
      }
    } catch (e: any) {
      logError('approval', e, {doctype: 'SOA Request', name: a.name, action: op});
      Alert.alert(t('soa.notdone'), e?.message || t('gr.failed'));
    } finally {
      setBusy(null);
    }
  }
  const approve = () =>
    Alert.alert(t('soa.approve.ask'), [t('soa.approve.body', {who: a.requester.name}), check && !check.ok ? `⚠️ ${check.text}` : ''].filter(Boolean).join('\n\n'), [
      {text: t('cancel'), style: 'cancel'},
      {text: t('soa.approve'), onPress: () => run('approve')},
    ]);
  const button = (op: Op, label: string, onPress: () => void, look?: object, textLook?: object) => (
    <Pressable style={[styles.button, look, busy && styles.dim]} onPress={onPress} disabled={!!busy} accessibilityRole="button" accessibilityLabel={label}>
      {busy === op ? <ActivityIndicator size="small" color={op === 'approve' ? '#fff' : BRAND.accent} /> : <Text style={[styles.buttonText, textLook]}>{label}</Text>}
    </Pressable>
  );
  const row = (label: string, value: string) =>
    value ? (
      <View style={styles.row}>
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.value}>{value}</Text>
      </View>
    ) : null;
  const state = failed ? t('soa.state.failed') : waiting ? t('soa.state.you') : t(rejected ? 'soa.state.rejected' : 'soa.state.approved');
  return (
    <View style={[styles.card, dirStyle()]}>
      <View style={styles.head}>
        <Ionicons name="receipt-outline" size={16} color={BRAND.accent} />
        <Text style={styles.title}>{docName(a.documentType)}</Text>
        <Text style={[styles.badge, rejected || failed ? styles.no : waiting ? null : styles.ok]}>{state}</Text>
        {onFold ? <FoldButton onPress={onFold} label={documentText(language()).fold} /> : null}
      </View>
      <Text style={styles.ref}>{a.name}</Text>
      {row(t('soa.customer'), a.customerName || a.customer)}
      {row(t('soa.from'), a.requester.name)}
      {row(t('soa.period'), periodText(a.documentType, a.fromDate, a.toDate))}
      {row(t('soa.note.short'), a.note)}
      {check ? <Text style={[styles.check, check.ok ? styles.ok : styles.no]}>{check.text}</Text> : null}
      {failed ? <Text style={[styles.check, styles.no]}>{t('soa.failed.why', {why: a.error})}</Text> : null}
      {waiting ? null : (
        <Text style={styles.decided}>
          {t(rejected ? 'soa.rejected.by' : 'soa.approved.by', {who: a.decidedBy?.name || ''})} · {a.decidedOn.slice(0, 16)}
        </Text>
      )}
      {rejected && a.reason ? <Text style={styles.value}>{t('soa.reason', {reason: a.reason})}</Text> : null}
      {waiting && !done ? (
        <View style={styles.actions}>
          {button('pdf', t('soa.pdf'), () => run('pdf'), styles.plain, styles.plainText)}
          {failed ? null : button('approve', t('soa.approve'), approve)}
          {button('reject', t('soa.reject'), () => setAsking(true), styles.reject, styles.rejectText)}
          {button('recheck', t('soa.recheck'), () => run('recheck'), styles.plain, styles.plainText)}
        </View>
      ) : null}

      <Modal visible={asking} transparent animationType="fade" onRequestClose={() => setAsking(false)}>
        <View style={styles.backdrop}>
          <View style={[styles.sheet, dirStyle()]}>
            <Text style={styles.title}>{t('soa.reject.ask')}</Text>
            <Text style={styles.ref}>{t('soa.reject.reason', {who: a.requester.name})}</Text>
            <TextInput
              style={[styles.input, fieldAlign(reason)]}
              value={reason}
              onChangeText={setReason}
              multiline
              maxLength={500}
              accessibilityLabel={t('soa.reject.reason', {who: a.requester.name})}
            />
            <View style={styles.actions}>
              <Pressable style={[styles.button, styles.plain]} onPress={() => setAsking(false)} accessibilityRole="button">
                <Text style={styles.plainText}>{t('cancel')}</Text>
              </Pressable>
              <Pressable
                style={[styles.button, styles.danger]}
                onPress={() => (reason.trim() ? run('reject') : Alert.alert(t('soa.reject'), t('soa.reject.need')))}
                accessibilityRole="button"
                accessibilityLabel={t('soa.reject.ask')}>
                <Text style={styles.buttonText}>{t('soa.reject')}</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
      <Modal
        visible={!!pdf}
        animationType="slide"
        onRequestClose={() => {
          setPdf(null);
          dropErpPdf();
        }}>
        <SafeAreaView style={styles.full}>
          <View style={[styles.head, styles.pdfHead]}>
            <Text style={styles.title} numberOfLines={1}>{a.name}</Text>
            <Pressable
              onPress={() => {
                setPdf(null);
                dropErpPdf();
              }}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={t('close')}>
              <Ionicons name="close" size={24} color={BRAND.text} />
            </Pressable>
          </View>
          {pdf ? <Pdf page={pdf} /> : null}
        </SafeAreaView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {backgroundColor: BRAND.card, borderColor: BRAND.accent, borderWidth: 1, borderRadius: 12, padding: 12, marginVertical: 4, alignSelf: 'center', width: '90%'},
  head: {flexDirection: 'row', alignItems: 'center', gap: 6},
  title: {flex: 1, fontWeight: '700', color: BRAND.text, fontSize: 15},
  badge: {fontSize: 11, color: BRAND.sub, backgroundColor: BRAND.bg, borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2, overflow: 'hidden'},
  ok: {color: '#067647', backgroundColor: '#dcfae6'},
  no: {color: BRAND.danger, backgroundColor: '#fee4e2'},
  ref: {color: BRAND.muted, fontSize: 12, marginTop: 2},
  row: {flexDirection: 'row', gap: 8, marginTop: 6},
  label: {color: BRAND.muted, width: 70, fontSize: 13},
  value: {flex: 1, color: BRAND.text, fontSize: 13},
  check: {marginTop: 10, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, fontSize: 13, fontWeight: '600', overflow: 'hidden'},
  decided: {marginTop: 8, fontWeight: '600', fontSize: 13, color: BRAND.text},
  actions: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12},
  button: {backgroundColor: BRAND.accent, borderRadius: 18, paddingHorizontal: 16, minHeight: 40, justifyContent: 'center', borderWidth: 1, borderColor: BRAND.accent},
  buttonText: {color: '#fff', fontWeight: '600'},
  plain: {backgroundColor: 'transparent', borderColor: BRAND.line},
  plainText: {color: BRAND.text, fontWeight: '600'},
  reject: {backgroundColor: 'transparent', borderColor: BRAND.danger},
  rejectText: {color: BRAND.danger},
  danger: {backgroundColor: BRAND.danger, borderColor: BRAND.danger},
  dim: {opacity: 0.55},
  backdrop: {flex: 1, backgroundColor: 'rgba(16,24,40,0.45)', justifyContent: 'center', padding: 24},
  sheet: {backgroundColor: BRAND.card, borderRadius: 14, padding: 16, gap: 6},
  input: {borderWidth: 1, borderColor: BRAND.line, borderRadius: 8, padding: 8, marginTop: 8, minHeight: 70, color: BRAND.text, textAlignVertical: 'top'},
  full: {flex: 1, backgroundColor: BRAND.card},
  pdfHead: {padding: 14},
});
