import React, {useEffect, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  Modal,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {WebView} from 'react-native-webview';
import {BRAND} from '../config';
import {currentSession} from '../session';
import {
  costSheetUrl,
  decideDocument,
  docCostSheets,
  docActions,
  docFace,
  docPdfUrl,
  docPopups,
  docState,
  documentText,
  money,
  num,
  day,
  when,
  paymentHistoryUrl,
  receiptUrl,
  type CostSheet,
  type DocAction,
  type DocPopup,
  type DocumentApproval,
} from '../documents';
import {loadErpPdfViewer} from '../downloads';
import {Pdf} from './MediaViewer';
import {deviceLang} from '../../twoFactor';
import type {Message} from '../types';

// A Sales Order, Quotation, Purchase Order or vehicle expense card in its approvals group.
// Everyone in the group sees the face and can open the popups; only the people ERP names get
// buttons (the CEO: Approve / Reject while it waits, "Reject approval" on an approved card).
// The card updates by itself when ERP saves a decision (the panel republishes the message).
export function DocumentCard({m}: {m: Message}) {
  const a = m.approval as unknown as DocumentApproval;
  const [lang] = useState(deviceLang);
  const t = documentText(lang);
  const ar = lang === 'ar';
  const dir = ar ? styles.rtlText : null;
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState<DocAction | null>(null);
  const [reason, setReason] = useState('');
  const [popup, setPopup] = useState<DocPopup | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const actions = docActions(a, currentSession()?.user);
  const state = docState(a, lang);

  async function decide(action: DocAction) {
    if (action !== 'Approve' && !reason.trim()) return Alert.alert(t.notDone, t.needReason);
    setBusy(true);
    try {
      await decideDocument(a, action, reason);
      setRejecting(null);
      setReason('');
    } catch (e: any) {
      Alert.alert(t.notDone, e.message || t.tryAgain);
    } finally {
      setBusy(false);
    }
  }
  // PDF: the iPhone shows ERP's PDF in the sheet below. Android's WebView can't show a PDF, so the
  // sheet holds Messenger's own PDF viewer with the PDF in it (nothing goes to another app).
  const [pdfPage, setPdfPage] = useState<{html: string; baseUrl: string} | null>(null);
  async function openPopup(kind: DocPopup) {
    if (kind !== 'pdf' || Platform.OS !== 'android') return setPopup(kind);
    if (pdfBusy) return;
    setPdfBusy(true);
    try {
      const page = await loadErpPdfViewer(docPdfUrl(a), a.name, lang);
      if (!page) return Alert.alert(t.notDone, t.pdfFailed);
      setPdfPage(page);
      setPopup('pdf');
    } finally {
      setPdfBusy(false);
    }
  }
  const closePopup = () => {
    setPopup(null);
    setPdfPage(null);
  };
  const approve = () =>
    Alert.alert(t.confirm(a.name), t.confirmBody, [
      {text: t.cancel, style: 'cancel'},
      {text: t.approve, onPress: () => decide('Approve')},
    ]);

  return (
    <View style={[styles.card, ar ? styles.rtl : styles.ltr]}>
      <View style={styles.head}>
        <Ionicons name={a.vehicle ? 'car' : 'document-text'} size={16} color={BRAND.accent} />
        <Text style={[styles.title, dir]}>{t.titles[a.doctype] || a.doctype}</Text>
        <Text style={[styles.badge, state.tone === 'ok' && styles.ok, state.tone === 'no' && styles.no]}>{state.label}</Text>
      </View>
      <Text style={[styles.ref, dir]}>
        {a.name}
        {a.date ? ` · ${day(a.date)}` : ''}
      </Text>
      {docFace(a, lang).map(([label, value, red]) => (
        <View key={label} style={styles.row}>
          <Text style={[styles.label, dir]}>{label}</Text>
          <Text style={[styles.value, dir, red && styles.red]}>{value}</Text>
        </View>
      ))}

      <View style={styles.chips}>
        {docPopups(a).map(kind => (
          <Pressable key={kind} style={styles.chip} onPress={() => openPopup(kind)} accessibilityRole="button">
            {kind === 'pdf' && pdfBusy ? (
              <ActivityIndicator size="small" color={BRAND.accent} />
            ) : (
              <Text style={styles.chipText}>{t.popups[kind]}</Text>
            )}
          </Pressable>
        ))}
      </View>

      {busy ? (
        <ActivityIndicator color={BRAND.accent} style={styles.busy} />
      ) : rejecting ? (
        <View>
          <TextInput
            style={[styles.input, dir]}
            placeholder={t.reasonPlaceholder}
            value={reason}
            onChangeText={setReason}
            multiline
            maxLength={1000}
            autoFocus
          />
          <View style={styles.actions}>
            <Pressable style={[styles.button, styles.reject]} onPress={() => decide(rejecting)}>
              <Text style={[styles.buttonText, styles.rejectText]}>{rejecting === 'CEO Reject' ? t.sendBack : t.reject}</Text>
            </Pressable>
            <Pressable style={styles.plain} onPress={() => setRejecting(null)}>
              <Text style={styles.plainText}>{t.cancel}</Text>
            </Pressable>
          </View>
        </View>
      ) : (
        !!actions.length && (
          <View style={styles.actions}>
            {actions.map(action =>
              action === 'Approve' ? (
                <Pressable key={action} style={styles.button} onPress={approve} accessibilityLabel={t.approve}>
                  <Text style={styles.buttonText}>{t.approve}</Text>
                </Pressable>
              ) : (
                <Pressable key={action} style={[styles.button, styles.reject]} onPress={() => setRejecting(action)}>
                  <Text style={[styles.buttonText, styles.rejectText]}>{action === 'CEO Reject' ? t.sendBack : t.reject}</Text>
                </Pressable>
              ),
            )}
          </View>
        )
      )}

      <Modal visible={!!popup} animationType="slide" transparent={popup !== 'pdf'} onRequestClose={closePopup}>
        {popup === 'pdf' ? (
          <SafeAreaView style={styles.full}>
            <View style={styles.sheetHead}>
              <Text style={[styles.sheetTitle, dir]}>{`${t.titles[a.doctype]} ${a.name}`}</Text>
              <Pressable onPress={closePopup} accessibilityLabel={t.close} hitSlop={10}>
                <Ionicons name="close" size={24} color={BRAND.text} />
              </Pressable>
            </View>
            {pdfPage ? <Pdf page={pdfPage} /> : <WebView source={{uri: docPdfUrl(a)}} startInLoadingState style={styles.full} />}
          </SafeAreaView>
        ) : (
          <Pressable style={styles.backdrop} onPress={() => setPopup(null)}>
            <Pressable style={styles.sheet} onPress={() => {}}>
              <View style={styles.sheetHead}>
                <Text style={[styles.sheetTitle, dir]}>{popup ? `${t.popups[popup]} · ${a.name}` : ''}</Text>
                <Pressable onPress={() => setPopup(null)} accessibilityLabel={t.close} hitSlop={10}>
                  <Ionicons name="close" size={24} color={BRAND.text} />
                </Pressable>
              </View>
              <ScrollView contentContainerStyle={styles.sheetBody}>{popup ? <PopupBody kind={popup} a={a} lang={lang} /> : null}</ScrollView>
            </Pressable>
          </Pressable>
        )}
      </Modal>
    </View>
  );
}

function PopupBody({kind, a, lang}: {kind: DocPopup; a: DocumentApproval; lang: 'en' | 'ar'}) {
  const t = documentText(lang);
  const dir = lang === 'ar' ? styles.rtlText : null;
  const pair = (label: string, value: string, red = false) => (
    <View key={label} style={styles.row}>
      <Text style={[styles.label, dir]}>{label}</Text>
      <Text style={[styles.value, dir, red && styles.red]}>{value}</Text>
    </View>
  );
  if (kind === 'items') {
    const lines = a.lines || [];
    return (
      <View>
        {lines.map((l, i) => (
          <View key={i} style={styles.line}>
            <View style={styles.lineHead}>
              <Text style={[styles.lineName, dir]} numberOfLines={2}>
                {l.name || l.code}
              </Text>
              <Text style={styles.perKg}>{l.perKg != null ? `${num(l.perKg, 3)}/kg` : '—'}</Text>
            </View>
            <Text style={[styles.lineMeta, dir]}>
              {[
                `${num(l.qty)} ${l.uom || ''}`.trim(),
                l.kg != null ? `${num(l.kg)} kg` : t.noWeight,
                `${t.rate} ${num(l.rate)}`,
                `${t.net} ${num(l.net)}`,
              ].join(' · ')}
            </Text>
          </View>
        ))}
        <Text style={[styles.hint, dir]}>{t.perKgHint}</Text>
        {a.lineCount != null && a.lineCount > lines.length ? <Text style={[styles.hint, dir]}>{t.moreLines(lines.length, a.lineCount)}</Text> : null}
      </View>
    );
  }
  if (kind === 'account') {
    const acc = a.account;
    if (!acc) return <Text style={dir}>{t.noAccount}</Text>;
    return (
      <View>
        {pair(t.outstanding, money(acc.outstanding, a.currency))}
        {pair(t.overdue, money(acc.overdue, a.currency), acc.overdue > 0)}
        {pair(t.lastPayment, acc.lastPaymentDate ? `${money(acc.lastPaymentAmount, a.currency)} · ${day(acc.lastPaymentDate)}` : t.none)}
        <Pressable style={[styles.chip, styles.linkChip]} onPress={() => Linking.openURL(paymentHistoryUrl(acc)).catch(() => {})}>
          <Text style={styles.chipText}>{t.paymentHistory}</Text>
        </Pressable>
      </View>
    );
  }
  if (kind === 'cost') return <CostSheets a={a} lang={lang} />;
  if (kind === 'history')
    return (
      <View>
        {(a.history || []).map((h, i) => (
          <View key={i} style={styles.line}>
            <Text style={[styles.lineName, dir]}>{h.state}</Text>
            <Text style={[styles.lineMeta, dir]}>{[h.by?.name, when(h.at)].filter(Boolean).join(' · ')}</Text>
          </View>
        ))}
      </View>
    );
  if (kind === 'details')
    return (
      <View>
        {pair(t.popups.details, a.vehicle?.details || '')}
        {pair(t.invoice, a.vehicle?.invoiceNo || '—')}
        {pair(t.requestedBy, a.owner?.name || '')}
      </View>
    );
  if (kind === 'receipt') return <Image source={{uri: receiptUrl(a.vehicle?.receipt)}} style={styles.receipt} resizeMode="contain" />;
  return null;
}

// Cost calculator: looked up when the popup opens; each QCC opens in ERP (the browser, like Payment history).
function CostSheets({a, lang}: {a: DocumentApproval; lang: 'en' | 'ar'}) {
  const t = documentText(lang);
  const dir = lang === 'ar' ? styles.rtlText : null;
  const [found, setFound] = useState<{quotations: string[]; sheets: CostSheet[]} | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    docCostSheets(a).then(
      f => live && setFound(f),
      (e: any) => live && setError(e?.message || t.tryAgain),
    );
    return () => {
      live = false;
    };
  }, [a, t.tryAgain]);
  if (error) return <Text style={[styles.red, dir]}>{error}</Text>;
  if (!found) return <ActivityIndicator color={BRAND.accent} />;
  if (!found.quotations.length) return <Text style={dir}>{t.noQuotation}</Text>;
  if (!found.sheets.length) return <Text style={dir}>{t.noCost(found.quotations.join(', '))}</Text>;
  return (
    <View>
      {found.sheets.map(s => (
        <Pressable key={s.name} style={styles.line} onPress={() => Linking.openURL(costSheetUrl(s.name)).catch(() => {})} accessibilityRole="link">
          <Text style={[styles.lineName, styles.link, dir]}>{s.name}</Text>
          <Text style={[styles.lineMeta, dir]}>{t.costFor(s.quotation_name, s.modified ? day(s.modified) : '')}</Text>
        </Pressable>
      ))}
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
  rtlText: {writingDirection: 'rtl', textAlign: 'right'},
  head: {flexDirection: 'row', alignItems: 'center', gap: 6},
  title: {flex: 1, fontWeight: '700', color: BRAND.text, fontSize: 15},
  badge: {fontSize: 11, color: BRAND.sub, backgroundColor: BRAND.bg, borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2, overflow: 'hidden'},
  ok: {color: '#067647', backgroundColor: '#dcfae6'},
  no: {color: BRAND.danger, backgroundColor: '#fee4e2'},
  ref: {color: BRAND.muted, fontSize: 12, marginTop: 2, marginBottom: 4},
  row: {flexDirection: 'row', gap: 8, marginTop: 4},
  label: {color: BRAND.muted, width: 96, fontSize: 13},
  value: {flex: 1, color: BRAND.text, fontSize: 13},
  red: {color: BRAND.danger, fontWeight: '600'},
  chips: {flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10},
  chip: {borderWidth: 1, borderColor: BRAND.line, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 5, backgroundColor: BRAND.bg},
  chipText: {color: BRAND.text, fontSize: 12, fontWeight: '600'},
  linkChip: {alignSelf: 'flex-start', marginTop: 12},
  link: {color: BRAND.accent},
  actions: {flexDirection: 'row', gap: 8, marginTop: 10},
  button: {backgroundColor: BRAND.accent, borderRadius: 18, paddingHorizontal: 18, paddingVertical: 8},
  buttonText: {color: '#fff', fontWeight: '600'},
  reject: {backgroundColor: 'transparent', borderWidth: 1, borderColor: BRAND.danger},
  rejectText: {color: BRAND.danger},
  plain: {paddingHorizontal: 12, paddingVertical: 8},
  plainText: {color: BRAND.sub},
  input: {borderWidth: 1, borderColor: BRAND.line, borderRadius: 8, padding: 8, marginTop: 10, minHeight: 60, color: BRAND.text},
  busy: {marginTop: 10, alignSelf: 'flex-start'},
  backdrop: {flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'flex-end'},
  sheet: {backgroundColor: BRAND.card, borderTopLeftRadius: 16, borderTopRightRadius: 16, maxHeight: '80%', paddingBottom: 24},
  sheetHead: {flexDirection: 'row', alignItems: 'center', gap: 8, padding: 14, borderBottomWidth: 1, borderBottomColor: BRAND.line},
  sheetTitle: {flex: 1, fontWeight: '700', fontSize: 15, color: BRAND.text},
  sheetBody: {padding: 14},
  full: {flex: 1, backgroundColor: BRAND.card},
  line: {paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: BRAND.line},
  lineHead: {flexDirection: 'row', gap: 8, alignItems: 'flex-start'},
  lineName: {flex: 1, color: BRAND.text, fontWeight: '600', fontSize: 13},
  perKg: {color: BRAND.accent, fontWeight: '700', fontSize: 14},
  lineMeta: {color: BRAND.sub, fontSize: 12, marginTop: 2},
  hint: {color: BRAND.muted, fontSize: 12, marginTop: 10},
  receipt: {width: '100%', height: 420},
});
