import React, {useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  Modal,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {currentSession} from '../session';
import {
  AGEING,
  costSheetUrl,
  customerOf,
  decideDocument,
  lineKg,
  type CostTotals,
  docCostSheets,
  docItems,
  docPayments,
  docReceivable,
  requesterHistory,
  vehicleTotals,
  voidedRequest,
  receivableUrl,
  docActions,
  docDecided,
  docFace,
  docFoldLine,
  docPdfUrl,
  docPopups,
  erpDocUrl,
  docState,
  docTitle,
  docWaiting,
  docWaitingSince,
  documentText,
  money,
  num,
  day,
  when,
  waitedText,
  waitTone,
  paymentHistoryUrl,
  receiptUrl,
  type CostSheet,
  type DocAction,
  type DocPopup,
  type DocumentApproval,
} from '../documents';
import type {CostRow, EarlierRequest, Items, VehicleExpense, VehicleTotals} from '../documents';
import {canShareFiles, dropErpPdf, loadErpPdfViewer, saveLocalPdf, shareLocal} from '../downloads';
import {shareErpPdf} from '../whatsapp';
import {Pdf} from './MediaViewer';
import {deviceLang} from '../../twoFactor';
import type {Message} from '../types';
import {logError} from '../errorLog';
import {FoldButton, FoldedCard, useFold} from './FoldedCard';
import {hasReason, reasonsFor, refreshPendingSoon, toggleReason} from '../waiting';

// A Sales Order, Quotation, Purchase Order, vehicle, general request or credit note card in its approvals group.
// Everyone in the group sees the face and can open the popups; only the people ERP names get
// buttons (the CEO: Approve / Reject while it waits, "Reject approval" on an approved card).
// The card updates by itself when ERP saves a decision (the panel republishes the message).
// A card waiting for a decision shows how long it has waited; a decided one folds to a line (FoldedCard),
// and a tap opens it again.
// Forward (onForward) sends the card's text, never its buttons, to other chats with a message of one's own.
export function DocumentCard({m, onForward}: {m: Message; onForward?: (m: Message) => void}) {
  const a = m.approval as unknown as DocumentApproval;
  const [lang] = useState(deviceLang);
  const [open, toggle] = useFold(m.id);
  const decided = docDecided(a);
  if (decided && !open) {
    const state = docState(a, lang);
    return (
      <FoldedCard
        icon={a.vehicle ? 'car' : 'document-text'}
        title={docTitle(a, lang)}
        number={a.name}
        state={state.label}
        tone={state.tone}
        line={docFoldLine(a, lang)}
        rtl={lang === 'ar'}
        hint={documentText(lang).tapToOpen}
        onOpen={toggle}
      />
    );
  }
  return <OpenDocumentCard m={m} lang={lang} onFold={decided ? toggle : undefined} onForward={onForward} />;
}

// How long it has waited at this step ("Waiting 5h"): amber from 4 hours (the approver has been reminded),
// red from a day. Counts on while the chat is open.
function WaitingAge({a, posted, lang}: {a: DocumentApproval; posted?: string; lang: 'en' | 'ar'}) {
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => tick(n => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);
  const since = docWaitingSince(a, posted);
  if (!since) return null;
  const ms = Date.now() - since.getTime();
  const tone = waitTone(ms);
  return (
    <Text style={[styles.age, tone === 'late' && styles.ageLate, tone === 'old' && styles.ageOld]} numberOfLines={1}>
      {`⏳ ${documentText(lang).waitingFor(waitedText(ms, lang))}`}
    </Text>
  );
}

function OpenDocumentCard({
  m,
  lang,
  onFold,
  onForward,
}: {
  m: Message;
  lang: 'en' | 'ar';
  onFold?: () => void;
  onForward?: (m: Message) => void;
}) {
  const a = m.approval as unknown as DocumentApproval;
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
  // Ready-made reasons for this kind of document (the panel's list; Reject only, not Hold). A chip adds its
  // reason to the box (tapped again, takes it out); "Other" opens the keyboard to write one.
  const quick = reasonsFor(a.doctype, lang);
  const reasonBox = useRef<TextInput>(null);

  async function decide(action: DocAction) {
    if (action !== 'Approve' && !reason.trim()) return Alert.alert(t.notDone, t.needReason);
    setBusy(true);
    try {
      await decideDocument(a, action, reason);
      setRejecting(null);
      setReason('');
      // "Waiting for me" loses it (the panel updates the card a moment later).
      refreshPendingSoon(2500);
    } catch (e: any) {
      logError('approval', e, {doctype: a.doctype, name: a.name, action, state: a.state});
      Alert.alert(t.notDone, e.message || t.tryAgain);
    } finally {
      setBusy(false);
    }
  }
  // PDF: the sheet below holds Messenger's own PDF viewer (as for a PDF sent in a chat) with ERP's PDF
  // in it, on Android and iPhone alike; nothing goes to another app or the phone's files.
  const [pdfPage, setPdfPage] = useState<{html: string; baseUrl: string; path: string} | null>(null);
  // Share and Download in the PDF viewer's header: the PDF already on the phone (loadErpPdfViewer).
  // Share is Android's or iPhone's share sheet; an Android build without it (before 1.4) sends to WhatsApp.
  const [fileBusy, setFileBusy] = useState<'share' | 'save' | null>(null);
  async function fileAction(kind: 'share' | 'save') {
    if (!pdfPage || fileBusy) return;
    setFileBusy(kind);
    try {
      const name = `${a.name}.pdf`;
      if (kind === 'save') await saveLocalPdf(pdfPage.path, name);
      else if (canShareFiles()) await shareLocal(pdfPage.path, 'application/pdf', name);
      else if (!(await shareErpPdf(pdfPage.path, name))) Alert.alert(t.notDone, t.shareFailed);
    } catch (e: any) {
      logError('pdf', e, {doctype: a.doctype, name: a.name, action: kind});
      Alert.alert(t.notDone, e?.message || t.tryAgain);
    } finally {
      setFileBusy(null);
    }
  }
  async function openPopup(kind: DocPopup) {
    // A receipt that is a PDF (a medical report with a leave) opens in the same viewer.
    const file = a.vehicle?.receipt || a.request?.attachment || '';
    const attached = kind === 'receipt' && /\.pdf$/i.test(file);
    if (kind !== 'pdf' && !attached) return setPopup(kind);
    const url = attached ? receiptUrl(file) : docPdfUrl(a);
    if (pdfBusy) return;
    setPdfBusy(true);
    try {
      // ERP now and then fails to make the PDF (it fetches the letterhead images over the network):
      // up to 3 tries before saying it couldn't.
      let page = await loadErpPdfViewer(url, a.name, lang);
      for (let i = 1; i < 3 && !page; i++) {
        await new Promise(r => setTimeout(r, 800 * i));
        page = await loadErpPdfViewer(url, a.name, lang);
      }
      if (!page) {
        logError('pdf', 'PDF could not open after 3 tries', {doctype: a.doctype, name: a.name});
        return Alert.alert(t.notDone, t.pdfFailed);
      }
      setPdfPage(page);
      setPopup('pdf');
    } finally {
      setPdfBusy(false);
    }
  }
  // Opens the box empty: a reason typed for Reject and then cancelled never goes along as an approval's note.
  const ask = (action: DocAction) => {
    setReason('');
    setRejecting(action);
  };
  const closePopup = () => {
    setPopup(null);
    if (pdfPage) dropErpPdf();
    setPdfPage(null);
  };
  // Reject, Send back (Reject on an approved document) or Hold: each asks for a reason first. Approve asks
  // for an optional note where ERP keeps one (canNote: quotations), else only to confirm.
  const actionLabel = (action: DocAction) => (action === 'Approve' ? t.approve : action === 'CEO Reject' ? t.sendBack : action === 'Hold' ? t.hold : t.reject);
  const approve = () =>
    a.canNote ? ask('Approve') : Alert.alert(t.confirm(a.name), t.confirmBody, [
      {text: t.cancel, style: 'cancel'},
      {text: t.approve, onPress: () => decide('Approve')},
    ]);

  return (
    <View style={[styles.card, ar ? styles.rtl : styles.ltr]} testID="approval-card">
      <View style={styles.head}>
        <Ionicons name={a.vehicle ? 'car' : 'document-text'} size={16} color={BRAND.accent} />
        <Text style={[styles.title, dir]}>{docTitle(a, lang)}</Text>
        <Text style={[styles.badge, state.tone === 'ok' && styles.ok, state.tone === 'no' && styles.no]}>{state.label}</Text>
        {onFold ? <FoldButton onPress={onFold} label={t.fold} /> : null}
      </View>
      <View style={styles.refRow}>
        <Text style={[styles.ref, dir]}>
          {a.name}
          {a.date ? ` · ${day(a.date)}` : ''}
        </Text>
        {docWaiting(a) ? <WaitingAge a={a} posted={m.createdAt} lang={lang} /> : null}
      </View>
      {docFace(a, lang).map(([label, value, red]) => (
        <View key={label} style={styles.row}>
          <Text style={[styles.label, dir]}>{label}</Text>
          <Text style={[styles.value, dir, red && styles.red]}>{value}</Text>
        </View>
      ))}

      <View style={styles.chips}>
        {docPopups(a).map(kind => (
          <Pressable key={kind} style={styles.chip} onPress={() => openPopup(kind)} accessibilityRole="button" testID={`approval-chip-${kind}`}>
            {kind === 'pdf' && pdfBusy ? (
              <ActivityIndicator size="small" color={BRAND.accent} />
            ) : (
              <Text style={styles.chipText}>{kind === 'receipt' && a.doctype === 'Leave Application' ? t.attachment : t.popups[kind]}</Text>
            )}
          </Pressable>
        ))}
        <Pressable style={styles.chip} onPress={() => Linking.openURL(erpDocUrl(a.doctype, a.name)).catch(() => {})} accessibilityRole="link">
          <Text style={styles.chipText}>{t.openErp}</Text>
        </Pressable>
        {onForward && a.doctype !== 'Salary Change' ? (
          <Pressable style={styles.chip} onPress={() => onForward(m)} accessibilityRole="button" testID="approval-forward">
            <Text style={styles.chipText}>{t.forward}</Text>
          </Pressable>
        ) : null}
      </View>

      {busy ? (
        <ActivityIndicator color={BRAND.accent} style={styles.busy} />
      ) : rejecting ? (
        <View>
          {rejecting === 'Approve' ? <Text style={[styles.hint, dir]}>{`${t.confirm(a.name)} ${t.confirmBody}`}</Text> : null}
          {rejecting !== 'Hold' && rejecting !== 'Approve' && quick.length ? (
            <View style={styles.reasons} accessibilityLabel={t.quickReasons}>
              {quick.map(r => {
                const on = hasReason(reason, r.text);
                return (
                  <Pressable
                    key={r.text}
                    style={[styles.reasonChip, on && styles.reasonOn]}
                    onPress={() => setReason(was => toggleReason(was, r.text))}
                    accessibilityRole="button"
                    accessibilityState={{selected: on}}>
                    <Text style={[styles.reasonText, dir]}>{r.label}</Text>
                  </Pressable>
                );
              })}
              <Pressable style={styles.reasonChip} onPress={() => reasonBox.current?.focus()} accessibilityRole="button">
                <Text style={[styles.reasonText, dir]}>{t.otherReason}</Text>
              </Pressable>
            </View>
          ) : null}
          <TextInput
            ref={reasonBox}
            style={[styles.input, dir]}
            placeholder={rejecting === 'Approve' ? t.notePlaceholder : rejecting === 'Hold' ? t.holdPlaceholder : t.reasonPlaceholder}
            value={reason}
            onChangeText={setReason}
            multiline
            maxLength={1000}
            // With ready-made reasons the keyboard waits until the box is tapped: a chip may be all it takes.
            // So it does for an approval: most have no note.
            autoFocus={rejecting !== 'Approve' && (rejecting === 'Hold' || !quick.length)}
          />
          {rejecting === 'CEO Reject' ? <Text style={[styles.hint, dir]}>{t.rejectApprovedHint}</Text> : null}
          <View style={styles.actions}>
            <Pressable style={[styles.button, rejecting === 'Hold' ? styles.hold : rejecting !== 'Approve' && styles.reject]} onPress={() => decide(rejecting)}>
              <Text style={[styles.buttonText, rejecting === 'Hold' ? styles.holdText : rejecting !== 'Approve' && styles.rejectText]}>{actionLabel(rejecting)}</Text>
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
                <Pressable key={action} style={[styles.button, action === 'Hold' ? styles.hold : styles.reject]} onPress={() => ask(action)}>
                  <Text style={[styles.buttonText, action === 'Hold' ? styles.holdText : styles.rejectText]}>{actionLabel(action)}</Text>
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
              <Text style={[styles.sheetTitle, dir]}>{`${docTitle(a, lang)} ${a.name}`}</Text>
              {pdfPage ? (
                <Pressable onPress={() => fileAction('share')} disabled={!!fileBusy} accessibilityLabel={ar ? 'مشاركة' : 'Share'} hitSlop={10}>
                  {fileBusy === 'share' ? (
                    <ActivityIndicator size="small" color={BRAND.accent} />
                  ) : (
                    <Ionicons name="share-social-outline" size={22} color={BRAND.text} />
                  )}
                </Pressable>
              ) : null}
              {pdfPage ? (
                <Pressable onPress={() => fileAction('save')} disabled={!!fileBusy} accessibilityLabel={ar ? 'تنزيل' : 'Download'} hitSlop={10}>
                  {fileBusy === 'save' ? (
                    <ActivityIndicator size="small" color={BRAND.accent} />
                  ) : (
                    <Ionicons name="download-outline" size={22} color={BRAND.text} />
                  )}
                </Pressable>
              ) : null}
              <Pressable onPress={closePopup} accessibilityLabel={t.close} hitSlop={10}>
                <Ionicons name="close" size={24} color={BRAND.text} />
              </Pressable>
            </View>
            {pdfPage ? <Pdf page={pdfPage} /> : null}
          </SafeAreaView>
        ) : (
          <View style={styles.backdrop}>
            {/* Tap outside closes. It sits behind the sheet, not around it: a Pressable around the
                ScrollView sometimes kept the finger, so long popups (Cost calculator) didn't scroll. */}
            <Pressable style={StyleSheet.absoluteFill} onPress={() => setPopup(null)} />
            <View style={styles.sheet} testID="approval-popup">
              <View style={styles.sheetHead}>
                <Text style={[styles.sheetTitle, dir]}>{popup ? `${t.popups[popup]} · ${a.name}` : ''}</Text>
                <Pressable onPress={() => setPopup(null)} accessibilityLabel={t.close} hitSlop={10} testID="approval-popup-close">
                  <Ionicons name="close" size={24} color={BRAND.text} />
                </Pressable>
              </View>
              <ScrollView contentContainerStyle={styles.sheetBody}>{popup ? <PopupBody kind={popup} a={a} lang={lang} /> : null}</ScrollView>
            </View>
          </View>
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
  if (kind === 'items') return <ItemsSheet a={a} lang={lang} />;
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
  if (kind === 'receivable') return <ReceivableSheet a={a} lang={lang} />;
  if (kind === 'payments') return <PaymentsSheet a={a} lang={lang} />;
  if (kind === 'expenses') return <VehicleTotalsSheet a={a} lang={lang} />;
  if (kind === 'requests') return <RequestHistorySheet a={a} lang={lang} />;
  if (kind === 'history')
    return (
      <View>
        {a.vehicle ? <VehicleExpenses x={a.vehicle.expenses} lang={lang} /> : null}
        {a.vehicle ? <Text style={[styles.groupTitle, dir]}>{t.thisRequest}</Text> : null}
        {(a.history || []).map((h, i) => (
          <View key={i} style={styles.line}>
            <Text style={[styles.lineName, dir]}>{h.state}</Text>
            <Text style={[styles.lineMeta, dir]}>{[h.by?.name, when(h.at)].filter(Boolean).join(' · ')}</Text>
          </View>
        ))}
      </View>
    );
  if (kind === 'details' && a.request)
    return (
      <View>
        {pair(t.popups.details, a.request.details || '—')}
        {pair(t.requestedBy, a.owner?.name || '')}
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
  if (kind === 'receipt') return <Image source={{uri: receiptUrl(a.vehicle?.receipt || a.request?.attachment)}} style={styles.receipt} resizeMode="contain" />;
  return null;
}

// The card's own snapshot of the lines: what Items shows when ERP doesn't answer.
function SnapshotLines({a, lang}: {a: DocumentApproval; lang: 'en' | 'ar'}) {
  const t = documentText(lang);
  const dir = lang === 'ar' ? styles.rtlText : null;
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
            {[`${num(l.qty)} ${l.uom || ''}`.trim(), l.kg != null ? `${num(lineKg(l, (l.uom || '').toUpperCase() === 'SET' || !l.net))} kg` : t.noWeight, `${t.rate} ${num(l.rate)}`, `${t.net} ${num(l.net)}`].join(' · ')}
          </Text>
        </View>
      ))}
      {a.lineCount != null && a.lineCount > lines.length ? <Text style={[styles.hint, dir]}>{t.moreLines(lines.length, a.lineCount)}</Text> : null}
    </View>
  );
}

// Items: every line in full, from ERP when the popup opens (see docItems).
function ItemsSheet({a, lang}: {a: DocumentApproval; lang: 'en' | 'ar'}) {
  const t = documentText(lang);
  const dir = lang === 'ar' ? styles.rtlText : null;
  const {found, error} = useErpLookup(() => docItems(a), t.tryAgain);
  if (error)
    return (
      <View>
        <Text style={[styles.red, dir]}>{`${error} ${t.itemsFromSnapshot}`}</Text>
        <SnapshotLines a={a} lang={lang} />
      </View>
    );
  if (!found) return <ActivityIndicator color={BRAND.accent} />;
  const v = found.value;
  const cur = a.currency;
  return (
    <View>
      <Text style={[styles.big, dir]}>{`${money(v.amount, cur)} ${t.beforeVat}`}</Text>
      <Text style={[styles.lineMeta, dir]}>{[t.lines(v.lines.length), v.kg != null ? `${num(v.kg)} kg` : t.noWeights].join(' · ')}</Text>
      {v.profit != null ? <Text style={[styles.lineMeta, dir]}>{`${t.profit} ${num(v.profit)}${v.margin != null ? ` (${num(v.margin, 1)}%)` : ''}`}</Text> : null}
      <View style={styles.gap} />
      <LinesTable v={v} po={a.doctype === 'Purchase Order'} lang={lang} />
      <Text style={[styles.hint, dir]}>{t.compactHint}</Text>
    </View>
  );
}

// ERP's item table, compact and as wide as the screen: a row per line with its code, qty, rate,
// amount (before VAT), weight, per kg (a set: with its parts), and valuation + profit (orders,
// quotations) or last buy (POs).
function LinesTable({v, po, lang}: {v: Items; po: boolean; lang: 'en' | 'ar'}) {
  const t = documentText(lang);
  const n0 = (x: number | null | undefined, d?: number) => (x != null ? num(x, d) : '—');
  const head = [t.qty, t.rate, t.amountLabel, t.kg, t.perKgCol, ...(po ? [t.lastBuyCol] : [t.valuationCol, t.profitCol])];
  const cell = (text: string, key: number, bold = false) => (
    <Text key={key} style={[styles.cell, bold ? styles.cellBold : null]} numberOfLines={2}>
      {text}
    </Text>
  );
  const totalPerKg = v.totals ? v.totals.all.perKg : v.kg ? v.amount / v.kg : null;
  const foot = ['', '', num(v.amount), v.kg != null ? num(v.kg) : '', totalPerKg != null ? num(totalPerKg, 3) : '', ...(po ? [''] : ['', v.profit != null ? num(v.profit) : ''])];
  return (
    <View>
      <View style={[styles.tableRow, styles.tableHead]}>
        <Text style={[styles.cellItem, styles.cellBold]}>{t.item}</Text>
        {head.map((h, k) => cell(h, k, true))}
      </View>
      {v.lines.map((l, i) => {
        const at = v.setOf[i];
        const set = at != null ? v.sets[at] : null;
        const own = set && l.isSet ? set.perKg : l.perKg;
        const partOf = at != null ? (l.isSet ? t.setWithParts(at + 1) : t.partOf(at + 1)) : '';
        const tail = po ? [n0(l.lastBuy)] : [n0(l.cost), l.profit != null ? `${num(l.profit)}${l.margin != null ? ` ${num(l.margin, 1)}%` : ''}` : '—'];
        const cells = [`${num(l.qty)} ${l.uom}`.trim(), num(l.rate), num(l.amount), n0(lineKg(l, at != null)), n0(own, 3), ...tail];
        return (
          <View key={i} style={styles.tableRow}>
            <View style={styles.cellItem}>
              <Text style={styles.cellName}>{`${i + 1}. ${l.name}`}</Text>
              <Text style={styles.cellSub}>{[l.code, l.brand, partOf].filter(Boolean).join(' · ')}</Text>
            </View>
            {cells.map((c, k) => cell(c, k, k === 4))}
          </View>
        );
      })}
      <View style={[styles.tableRow, styles.tableHead]}>
        <Text style={[styles.cellItem, styles.cellBold]}>{t.total}</Text>
        {foot.map((c, k) => cell(c, k, true))}
      </View>
    </View>
  );
}

// The vehicle's earlier requests (newest first) and what the last 12 months cost.
function VehicleExpenses({x, lang}: {x: {plate: string; rows: VehicleExpense[]} | null | undefined; lang: 'en' | 'ar'}) {
  const t = documentText(lang);
  const dir = lang === 'ar' ? styles.rtlText : null;
  if (!x) return <Text style={[styles.hint, dir]}>{t.noPlate}</Text>;
  if (!x.rows.length) return <Text style={[styles.hint, dir]}>{t.noEarlier(x.plate)}</Text>;
  const since = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
  const year12 = x.rows.filter(r => (r.date || '') >= since).reduce((n, r) => n + (r.amount || 0), 0);
  return (
    <View>
      <Text style={[styles.groupTitle, dir]}>{`${t.earlier(x.plate)} · ${t.last12(money(year12, 'SAR'))}`}</Text>
      {x.rows.map(r => (
        <View key={r.name} style={styles.line}>
          <View style={styles.lineHead}>
            <Text style={[styles.lineName, dir]}>{r.what}</Text>
            <Text style={styles.perKg}>{num(r.amount ?? 0)}</Text>
          </View>
          <Text style={[styles.lineMeta, dir]}>{[r.date ? day(r.date) : '', r.name, r.state].filter(Boolean).join(' · ')}</Text>
        </View>
      ))}
    </View>
  );
}

// Expenses: what the vehicle cost this year and last month (see vehicleTotals).
function VehicleTotalsSheet({a, lang}: {a: DocumentApproval; lang: 'en' | 'ar'}) {
  const t = documentText(lang);
  const dir = lang === 'ar' ? styles.rtlText : null;
  const {found, error} = useErpLookup<VehicleTotals | null>(() => vehicleTotals(a), t.tryAgain);
  if (error) return <Text style={[styles.red, dir]}>{error}</Text>;
  if (!found) return <ActivityIndicator color={BRAND.accent} />;
  const v = found.value;
  if (!v) return <Text style={[styles.hint, dir]}>{t.noPlateShort}</Text>;
  const month = new Date(`${v.month}T00:00:00`).toLocaleDateString(lang === 'ar' ? 'ar' : 'en-GB', {month: 'long', year: 'numeric'});
  return (
    <View>
      {[
        [t.ytd(v.year), v.ytd, v.ytdCount],
        [t.lastMonth(month), v.lastMonth, v.lastMonthCount],
      ].map(([label, amount, count]) => (
        <View key={label as string} style={styles.row}>
          <Text style={[styles.label, dir]}>{label as string}</Text>
          <Text style={[styles.value, dir]}>
            <Text style={styles.cellBold}>{money(amount as number, 'SAR')}</Text>
            {`  ·  ${t.requests(count as number)}`}
          </Text>
        </View>
      ))}
      <View style={styles.gap} />
      {v.rows.map(r => (
        <View key={r.name} style={styles.line}>
          <View style={styles.lineHead}>
            <Text style={[styles.lineName, dir]}>{r.what.replace(v.plate, '').replace(/^\s*-\s*/, '')}</Text>
            <Text style={styles.perKg}>{num(r.amount ?? 0)}</Text>
          </View>
          <Text style={[styles.lineMeta, dir]}>{[r.date ? day(r.date) : '', r.name].filter(Boolean).join(' · ')}</Text>
        </View>
      ))}
      <Text style={[styles.hint, dir]}>{t.vehicleHint(v.plate)}</Text>
    </View>
  );
}

// Request history: the employee's earlier general requests, newest first (see requesterHistory).
function RequestHistorySheet({a, lang}: {a: DocumentApproval; lang: 'en' | 'ar'}) {
  const t = documentText(lang);
  const dir = lang === 'ar' ? styles.rtlText : null;
  const {found, error} = useErpLookup<EarlierRequest[] | null>(() => requesterHistory(a), t.tryAgain);
  if (error) return <Text style={[styles.red, dir]}>{error}</Text>;
  if (!found) return <ActivityIndicator color={BRAND.accent} />;
  const rows = found.value;
  if (!rows) return <Text style={[styles.hint, dir]}>{t.noRequester}</Text>;
  const who = a.owner?.name || a.owner?.user || '';
  if (!rows.length) return <Text style={[styles.hint, dir]}>{t.noEarlierRequests(who)}</Text>;
  return (
    <View>
      <Text style={[styles.groupTitle, dir]}>{t.earlierRequests(who, rows.length)}</Text>
      {rows.map(r => (
        <View key={r.name} style={styles.line}>
          <View style={styles.lineHead}>
            <Text style={[styles.lineName, dir]}>{r.what || r.type}</Text>
            <Text style={styles.perKg}>{r.amount ? num(r.amount) : '—'}</Text>
          </View>
          <Text style={[styles.lineMeta, dir]}>
            {[r.date ? day(r.date) : '', r.name, r.what ? r.type : ''].filter(Boolean).join(' · ')}
            {r.state ? <Text style={voidedRequest(r.state) ? styles.red : null}>{` · ${r.state}`}</Text> : null}
          </Text>
        </View>
      ))}
    </View>
  );
}

// Cost calculator: looked up when the popup opens; each QCC opens in ERP (the browser, like Payment history).
function CostSheets({a, lang}: {a: DocumentApproval; lang: 'en' | 'ar'}) {
  const t = documentText(lang);
  const dir = lang === 'ar' ? styles.rtlText : null;
  const [found, setFound] = useState<{quotations: string[]; sheets: CostSheet[]; rows: CostRow[]; totals: CostTotals} | null>(null);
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
  const rows = found.rows;
  const sum = (k: 'amount' | 'cost' | 'profit') => rows.reduce((n, r) => n + r[k], 0);
  const head = [t.qty, t.netRateCol, t.amountLabel, t.valuationCol, t.costCol, t.profitCol, t.profitPctCol, t.markupCol];
  // Profit % = profit ÷ selling amount (before VAT) × 100; the total's is total profit ÷ total selling.
  const pct = (profit: number, amount: number) => (amount ? `${num((profit / amount) * 100, 1)}%` : '—');
  const total = {amount: sum('amount'), cost: sum('cost'), profit: sum('profit')};
  const cell = (text: string, key: number, extra?: object) => (
    <Text key={key} style={[styles.cell, extra]} numberOfLines={2}>
      {text}
    </Text>
  );
  return (
    <View>
      {rows.length ? (
        <View>
          <Text style={[styles.lineMeta, dir]}>{t.costFor(found.sheets[0].quotation_name, found.sheets[0].modified ? day(found.sheets[0].modified) : '')}</Text>
          <View style={[styles.tableRow, styles.tableHead]}>
            <Text style={[styles.cellItem, styles.cellBold]}>{t.item}</Text>
            {head.map((h, k) => cell(h, k, styles.cellBold))}
          </View>
          {rows.map((r, i) => (
            <View key={i} style={styles.tableRow}>
              <View style={styles.cellItem}>
                <Text style={styles.cellName}>{`${i + 1}. ${r.name}`}</Text>
                <Text style={styles.cellSub}>{[r.code, r.kg ? `${num(r.kg)} kg` : '', r.costPerKg ? `${t.costCol} ${num(r.costPerKg, 3)}/kg` : ''].filter(Boolean).join(' · ')}</Text>
              </View>
              {[num(r.qty), num(r.rate), num(r.amount), num(r.valuation), num(r.cost)].map((c, k) => cell(c, k))}
              {cell(num(r.profit), 5, r.profit < 0 ? styles.red : undefined)}
              {cell(pct(r.profit, r.amount), 6, r.profit < 0 ? styles.red : undefined)}
              {cell(r.markup != null ? `${num(r.markup, 1)}%` : '—', 7)}
            </View>
          ))}
          <View style={[styles.tableRow, styles.tableHead]}>
            <Text style={[styles.cellItem, styles.cellBold]}>{t.total}</Text>
            {['', '', num(total.amount), '', num(total.cost)].map((c, k) => cell(c, k, styles.cellBold))}
            {cell(num(total.profit), 5, [styles.cellBold, total.profit < 0 ? styles.red : null])}
            {cell(pct(total.profit, total.amount), 6, [styles.cellBold, total.profit < 0 ? styles.red : null])}
            {cell('', 7)}
          </View>
          <View style={styles.gap} />
          {[
            [t.totalSelling, num(total.amount), false],
            [t.totalCost, num(total.cost), false],
            [t.totalWeight, found.totals.kg ? `${num(found.totals.kg)} kg` : '—', false],
            [t.costPerKg, found.totals.costPerKg ? num(found.totals.costPerKg, 3) : '—', false],
            [t.totalProfit, num(total.profit), total.profit < 0],
            [t.profitPctCol, pct(total.profit, total.amount), total.profit < 0],
          ].map(([label, value, red]) => (
            <View key={label as string} style={styles.row}>
              <Text style={[styles.label, dir]}>{label as string}</Text>
              <Text style={[styles.value, styles.cellBold, dir, red ? styles.red : null]}>{value as string}</Text>
            </View>
          ))}
          <Text style={[styles.hint, dir]}>{t.profitPctHint}</Text>
          <View style={styles.gap} />
        </View>
      ) : null}
      {found.sheets.map(s => (
        <Pressable key={s.name} style={styles.line} onPress={() => Linking.openURL(costSheetUrl(s.name)).catch(() => {})} accessibilityRole="link">
          <Text style={[styles.lineName, styles.link, dir]}>{s.name}</Text>
          <Text style={[styles.lineMeta, dir]}>{t.costFor(s.quotation_name, s.modified ? day(s.modified) : '')}</Text>
        </Pressable>
      ))}
    </View>
  );
}

// A popup looked up in ERP when it opens: a spinner, then the answer or ERP's error.
function useErpLookup<T>(load: () => Promise<T>, tryAgain: string) {
  const [found, setFound] = useState<{value: T} | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    load().then(
      value => live && setFound({value}),
      (e: any) => live && setError(e?.message || tryAgain),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return {found, error};
}
const year = (iso?: string | null) => (iso ? `${day(iso)} ${iso.slice(0, 4)}` : '');

// Receivable: ERP's Accounts Receivable for the card's customer (see docReceivable).
function ReceivableSheet({a, lang}: {a: DocumentApproval; lang: 'en' | 'ar'}) {
  const t = documentText(lang);
  const dir = lang === 'ar' ? styles.rtlText : null;
  const {found, error} = useErpLookup(() => docReceivable(a), t.tryAgain);
  if (error) return <Text style={[styles.red, dir]}>{error}</Text>;
  if (!found) return <ActivityIndicator color={BRAND.accent} />;
  const v = found.value;
  if (!v) return <Text style={dir}>{t.noCustomer}</Text>;
  return (
    <View>
      <Text style={[styles.big, dir]}>{money(v.total, v.currency)}</Text>
      <Text style={[styles.lineMeta, dir]}>{t.outstandingFrom(customerOf(a), day(v.today))}</Text>
      <View style={styles.ageing}>
        {AGEING.map((label, i) => (
          <View key={label} style={styles.ageCell}>
            <Text style={styles.ageLabel}>{label}</Text>
            <Text style={[styles.ageValue, v.buckets[i] > 0 && i >= 2 && styles.red]} numberOfLines={1} adjustsFontSizeToFit>
              {num(v.buckets[i])}
            </Text>
          </View>
        ))}
      </View>
      {v.rows.length ? (
        v.rows.map(r => (
          <View key={r.name} style={styles.line}>
            <View style={styles.lineHead}>
              <Text style={[styles.lineName, dir]}>{r.name}</Text>
              <Text style={styles.amount}>{num(r.outstanding)}</Text>
            </View>
            <Text style={[styles.lineMeta, dir, r.age > 60 && r.outstanding > 0 && styles.red]}>
              {r.outstanding < 0
                ? `${t.notAllocated(r.type)} · ${t.days(r.age)}`
                : [day(r.date), r.due && `${t.due} ${day(r.due)}`, `${t.invoiced} ${num(r.invoiced)}`, t.days(r.age)].filter(Boolean).join(' · ')}
            </Text>
          </View>
        ))
      ) : (
        <Text style={[styles.hint, dir]}>{t.nothingOutstanding}</Text>
      )}
      <Text style={[styles.hint, dir]}>{t.arHint}</Text>
      <Pressable style={[styles.chip, styles.linkChip]} onPress={() => Linking.openURL(receivableUrl(a, v.today)).catch(() => {})}>
        <Text style={styles.chipText}>{t.openReport}</Text>
      </Pressable>
    </View>
  );
}

// Payments: the customer's receipts, newest first, and the average days from invoice to payment (see docPayments).
function PaymentsSheet({a, lang}: {a: DocumentApproval; lang: 'en' | 'ar'}) {
  const t = documentText(lang);
  const dir = lang === 'ar' ? styles.rtlText : null;
  const {found, error} = useErpLookup(() => docPayments(a), t.tryAgain);
  if (error) return <Text style={[styles.red, dir]}>{error}</Text>;
  if (!found) return <ActivityIndicator color={BRAND.accent} />;
  const v = found.value;
  if (!v) return <Text style={dir}>{t.noCustomer}</Text>;
  return (
    <View>
      <Text style={[styles.big, dir]}>{v.avgDays == null ? t.noAverage : t.paysIn(v.avgDays)}</Text>
      <Text style={[styles.lineMeta, dir]}>{v.avgDays == null ? t.noAverageWhy : t.avgBasis(v.invoices, year(v.since))}</Text>
      <View style={styles.gap} />
      {v.payments.length ? (
        v.payments.map(p => (
          <View key={p.name} style={styles.line}>
            <View style={styles.lineHead}>
              <Text style={[styles.lineName, dir]}>{[year(p.date), p.mode].filter(Boolean).join(' · ')}</Text>
              <Text style={styles.amount}>{money(p.amount, 'SAR')}</Text>
            </View>
            <Text style={[styles.lineMeta, dir]}>{`${p.name} · ${t.forRefs(p.refs)}`}</Text>
          </View>
        ))
      ) : (
        <Text style={[styles.hint, dir]}>{t.noPayments}</Text>
      )}
      {v.more ? <Text style={[styles.hint, dir]}>{t.latest30}</Text> : null}
      {a.account ? (
        <Pressable style={[styles.chip, styles.linkChip]} onPress={() => Linking.openURL(paymentHistoryUrl(a.account!)).catch(() => {})}>
          <Text style={styles.chipText}>{t.paymentHistory}</Text>
        </Pressable>
      ) : null}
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
  ref: {flex: 1, color: BRAND.muted, fontSize: 12},
  refRow: {flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2, marginBottom: 4},
  age: {fontSize: 11, color: BRAND.sub, fontWeight: '600'},
  ageLate: {color: '#b45309'},
  ageOld: {color: BRAND.danger},
  reasons: {flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10},
  reasonChip: {borderWidth: 1, borderColor: BRAND.line, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 5, backgroundColor: BRAND.bg},
  reasonOn: {borderColor: BRAND.danger, backgroundColor: '#fee4e2'},
  reasonText: {color: BRAND.text, fontSize: 12},
  row: {flexDirection: 'row', gap: 8, marginTop: 4},
  label: {color: BRAND.muted, width: 96, fontSize: 13},
  itemLabel: {color: BRAND.muted, width: 96, fontSize: 12},
  value: {flex: 1, color: BRAND.text, fontSize: 13},
  red: {color: BRAND.danger, fontWeight: '600'},
  chips: {flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10},
  chip: {borderWidth: 1, borderColor: BRAND.line, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 5, backgroundColor: BRAND.bg},
  chipText: {color: BRAND.text, fontSize: 12, fontWeight: '600'},
  linkChip: {alignSelf: 'flex-start', marginTop: 12},
  link: {color: BRAND.accent},
  big: {color: BRAND.text, fontWeight: '700', fontSize: 18},
  gap: {height: 6},
  amount: {color: BRAND.text, fontWeight: '700', fontSize: 13},
  ageing: {flexDirection: 'row', gap: 4, marginTop: 10, marginBottom: 6, direction: 'ltr'},
  ageCell: {flex: 1, backgroundColor: BRAND.bg, borderRadius: 8, paddingVertical: 6, paddingHorizontal: 4, alignItems: 'center'},
  ageLabel: {color: BRAND.muted, fontSize: 11},
  ageValue: {color: BRAND.text, fontSize: 12, fontWeight: '600'},
  actions: {flexDirection: 'row', gap: 8, marginTop: 10},
  button: {backgroundColor: BRAND.accent, borderRadius: 18, paddingHorizontal: 18, paddingVertical: 8},
  buttonText: {color: '#fff', fontWeight: '600'},
  reject: {backgroundColor: 'transparent', borderWidth: 1, borderColor: BRAND.danger},
  rejectText: {color: BRAND.danger},
  hold: {backgroundColor: 'transparent', borderWidth: 1, borderColor: '#b45309'},
  holdText: {color: '#b45309'},
  plain: {paddingHorizontal: 12, paddingVertical: 8},
  plainText: {color: BRAND.sub},
  input: {borderWidth: 1, borderColor: BRAND.line, borderRadius: 8, padding: 8, marginTop: 10, minHeight: 60, color: BRAND.text},
  busy: {marginTop: 10, alignSelf: 'flex-start'},
  backdrop: {flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'flex-end'},
  sheet: {backgroundColor: BRAND.card, borderTopLeftRadius: 16, borderTopRightRadius: 16, maxHeight: '80%', paddingBottom: 24},
  sheetHead: {flexDirection: 'row', alignItems: 'center', gap: 8, padding: 14, borderBottomWidth: 1, borderBottomColor: BRAND.line},
  sheetTitle: {flex: 1, fontWeight: '700', fontSize: 15, color: BRAND.text},
  shareButton: {marginEnd: 6},
  sheetBody: {padding: 14},
  full: {flex: 1, backgroundColor: BRAND.card},
  line: {paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: BRAND.line},
  tableRow: {flexDirection: 'row', alignItems: 'center', paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: BRAND.line},
  tableHead: {backgroundColor: BRAND.line},
  cellItem: {flex: 2.4, paddingHorizontal: 2},
  cellName: {color: BRAND.text, fontWeight: '600', fontSize: 10},
  cellSub: {color: BRAND.sub, fontSize: 9},
  cell: {flex: 1, textAlign: 'right', paddingHorizontal: 2, color: BRAND.text, fontSize: 9.5},
  cellBold: {fontWeight: '700', color: BRAND.text, fontSize: 9.5},
  lineHead: {flexDirection: 'row', gap: 8, alignItems: 'flex-start'},
  lineName: {flex: 1, color: BRAND.text, fontWeight: '600', fontSize: 13},
  perKg: {color: BRAND.accent, fontWeight: '700', fontSize: 14},
  lineMeta: {color: BRAND.sub, fontSize: 12, marginTop: 2},
  hint: {color: BRAND.muted, fontSize: 12, marginTop: 10},
  groupTitle: {color: BRAND.text, fontWeight: '700', fontSize: 13, marginTop: 12, marginBottom: 2},
  groupRow: {flexDirection: 'row', gap: 8, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: BRAND.line},
  groupName: {flex: 1},
  groupNums: {alignItems: 'flex-end'},
  leftOut: {color: BRAND.danger, fontSize: 11, fontWeight: '600', marginTop: 2},
  receipt: {width: '100%', height: 420},
});
