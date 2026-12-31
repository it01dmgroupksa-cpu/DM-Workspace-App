import React, {useEffect, useState} from 'react';
import {ActivityIndicator, Alert, Linking, Modal, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, View} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import {Ionicons} from '@expo/vector-icons';
import {GestureHandlerRootView} from 'react-native-gesture-handler';
import {BRAND} from '../config';
import {
  deliveryFileUrl,
  invoiceLine,
  invoicePdfUrl,
  kg,
  nextStep,
  onTapsChange,
  proofOf,
  safeMaps,
  stamp,
  stepPhoto,
  STEPS,
  tapStep,
  tel,
  uploadProof,
  waitingPhotos,
  waitingTaps,
  watchNetwork,
  type DeliveryCardData,
  type ProofKind,
  type Step,
  type StepPhoto,
} from '../deliveries';
import {loadErpPdfViewer} from '../downloads';
import {erpDocUrl} from '../documents';
import {Pdf, ZoomableImage} from './MediaViewer';
import {PdfActions} from './PdfActions';
import {logError} from '../errorLog';
import type {Message} from '../types';
import {FoldButton, FoldedCard, useFold} from './FoldedCard';

type Proof = NonNullable<DeliveryCardData['proofs']>[number];
const LOAD_PHOTOS = ['Loaded photo', 'Unloaded photo'] as const;
const PHOTO_TEXT: Record<Exclude<ProofKind, StepPhoto>, {ask: string; saved: string}> = {
  'Signed delivery note': {ask: 'Take a photo of the signed delivery note, or choose one.', saved: 'The signed delivery note is saved in ERP.'},
  'Delivered photo': {ask: 'Take a photo of the delivered goods, or choose one.', saved: 'Saved in ERP: this delivery is marked done.'},
  'Loaded photo': {ask: 'Take a photo of the loaded goods, or choose one.', saved: 'The loaded photo is saved in ERP.'},
  'Unloaded photo': {ask: 'Take a photo of the unloaded goods, or choose one.', saved: 'The unloaded photo is saved in ERP.'},
};

// A delivery note card from Durar Assistant (see ../deliveries). Prices are never on it.
// Warehouse card: details, items, PDF, the trip so far, every photo to view, the loaded photo (the warehouse only
// loads: an unloaded photo from before 2026-12-30 still shows), "Upload signed delivery note".
// The driver is chosen on the delivery note in ERP, not here.
// Driver card: pickup and site, the trip buttons (saved on the phone with no network) and,
// once at site, "Upload delivered photo", which marks the delivery done. No PDF: the warehouse gives the
// driver the printed note (2026-12-30).
// An uploaded photo opens with a tap on its line, and the PDF opens, for everyone in the group (deliveryFileUrl).
// A cancelled note shows only that it was cancelled.
// A delivered note folds to a line (FoldedCard); a tap opens it again. A cancelled one stays as it is (short,
// with its warning).
export function DeliveryCard({m}: {m: Message}) {
  const a = m.approval as unknown as DeliveryCardData;
  const [open, toggle] = useFold(m.id);
  const done = a.state === 'Delivered';
  if (done && !open) {
    const proof = proofOf(a, 'Delivered photo') || proofOf(a, 'Signed delivery note');
    return (
      <FoldedCard
        icon={a.card === 'driver' ? 'car' : 'cube-outline'}
        title="Delivery note"
        number={a.name}
        state="Delivered"
        tone="ok"
        line={[a.customer, kg(a.totalWeight), a.driver?.name, proof ? [proof.by, stamp(proof.at)].filter(Boolean).join(' · ') : ''].filter(Boolean).join(' · ')}
        hint="Tap to open the card"
        onOpen={toggle}
      />
    );
  }
  return <OpenDeliveryCard m={m} onFold={done ? toggle : undefined} />;
}

function OpenDeliveryCard({m, onFold}: {m: Message; onFold?: () => void}) {
  const a = m.approval as unknown as DeliveryCardData;
  const driverCard = a.card === 'driver';
  const [, redraw] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [items, setItems] = useState(false);
  const [pdf, setPdf] = useState<{title: string; share: boolean; page: {html: string; baseUrl: string; path: string}} | null>(null);

  const [shown, setShown] = useState<{title: string; url: string; loaded?: boolean} | null>(null);

  useEffect(() => {
    watchNetwork();
    return onTapsChange(() => redraw(n => n + 1));
  }, []);

  if (a.state === 'Cancelled')
    return (
      <View style={[styles.card, styles.cancelledCard]}>
        <View style={styles.head}>
          <Ionicons name="close-circle" size={16} color={BRAND.danger} />
          <Text style={styles.title}>Delivery note {a.name}</Text>
          <Text style={[styles.badge, styles.no]}>Cancelled</Text>
        </View>
        <Text style={styles.cancelText}>This delivery note was cancelled in ERP. Do not load or deliver it.</Text>
        {a.cancelled?.by ? <Text style={styles.muted}>Cancelled by {a.cancelled.by}{a.cancelled.at ? ` · ${stamp(a.cancelled.at)}` : ''}</Text> : null}
      </View>
    );

  const waiting = waitingTaps(a.name);
  const done: Step[] = [...(a.trip || []).map(t => t.step), ...waiting.map(t => t.step)];
  const next = nextStep(done);
  const atSite = done.includes('Site In') || done.includes('Site Out');
  const photosWaiting = waitingPhotos(a.name);
  const signed = proofOf(a, 'Signed delivery note');
  const delivered = proofOf(a, 'Delivered photo');
  const signedWaiting = photosWaiting.find(p => p.kind === 'Signed delivery note');
  const deliveredWaiting = photosWaiting.find(p => p.kind === 'Delivered photo');
  // Loaded and unloaded photos (warehouse card): in ERP, waiting on this phone, or not yet taken (no line).
  const loads = LOAD_PHOTOS.map(kind => ({kind, inErp: proofOf(a, kind), onPhone: photosWaiting.find(p => p.kind === kind)}));
  const invoice = invoiceLine(a);
  const lines = a.lines || [];
  const maps = safeMaps(a.site?.maps);
  const badgeTone = a.state === 'Delivered' ? styles.ok : a.state === 'Submitted' ? null : styles.going;

  async function openPdf(kind: 'dn' | 'invoice', name: string) {
    if (busy) return;
    setBusy('pdf');
    try {
      const url = kind === 'dn' ? await deliveryFileUrl(m.id) : invoicePdfUrl(name);
      let page = await loadErpPdfViewer(url, name, 'en');
      for (let i = 1; i < 3 && !page; i++) {
        await new Promise(r => setTimeout(r, 800 * i));
        page = await loadErpPdfViewer(url, name, 'en');
      }
      if (!page) return Alert.alert('PDF', kind === 'dn' ? 'The delivery note PDF could not open. Try again.' : 'The invoice could not open: you may not have access to invoices.');
      // Share is for the delivery note (no prices), not the customer's invoice.
      setPdf({title: `${kind === 'dn' ? 'Delivery note' : 'Invoice'} ${name}`, share: kind === 'dn', page});
    } catch (e: any) {
      Alert.alert('PDF', e?.message || 'The PDF could not open. Try again.');
    } finally {
      setBusy(null);
    }
  }

  async function openPhoto(p: Proof) {
    if (busy) return;
    setBusy('view');
    try {
      setShown({title: p.kind, url: await deliveryFileUrl(m.id, p.name)});
    } catch (e: any) {
      Alert.alert(p.kind, e?.message || 'The photo could not open. Try again.');
    } finally {
      setBusy(null);
    }
  }
  const PhotoLine = ({p}: {p: Proof}) => (
    <Pressable onPress={() => openPhoto(p)} style={styles.photoLine} accessibilityRole="button" accessibilityLabel={`Open ${p.kind.toLowerCase()}`}>
      <Ionicons name="image-outline" size={16} color={BRAND.accent} />
      <Text style={[styles.proof, styles.proofOk, styles.photoText]}>{`${p.kind} uploaded · ${[p.by, stamp(p.at)].filter(Boolean).join(' · ')}`}</Text>
      <Text style={styles.link}>View</Text>
    </Pressable>
  );

  async function tap(step: Step) {
    setBusy(step);
    try {
      // The camera, not the gallery: the photo shows where the driver is now. No photo, no step.
      const allowed = await ImagePicker.requestCameraPermissionsAsync();
      if (!allowed.granted) return Alert.alert(step, 'Allow the camera for Durar first: each step needs a photo.');
      const shot = await ImagePicker.launchCameraAsync({mediaTypes: ['images'], quality: 0.5, base64: true, exif: false});
      if (shot.canceled || !shot.assets[0]?.base64) return Alert.alert(step, 'Not saved: take a photo to record this step.');
      const r = await tapStep(a.name, step, shot.assets[0].base64);
      if (r.refused.length) Alert.alert(step, r.refused.join('\n'));
      else if (!r.sent) Alert.alert(step, 'Saved on this phone with the photo and time. It goes to ERP when the network is back. Keep the app installed until then.');
      else if (!r.place) Alert.alert(step, 'Saved. The location could not be read: turn on location for the next step.');
    } catch (e: any) {
      logError('erp', e, {what: 'delivery trip tap', name: a.name, step});
      Alert.alert(step, e?.message || 'Not saved. Try again.');
    } finally {
      setBusy(null);
    }
  }
  const confirmTap = (step: Step) =>
    Alert.alert(step, `Take a photo to record "${step}" for ${a.name}. The time and this phone's location are saved with it.`, [
      {text: 'Cancel', style: 'cancel'},
      {text: 'Take photo', onPress: () => tap(step)},
    ]);

  async function photo(kind: Exclude<ProofKind, StepPhoto>, from: 'camera' | 'library') {
    try {
      const allowed =
        from === 'camera' ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!allowed.granted) return Alert.alert('Photo', from === 'camera' ? 'Allow the camera for Durar first.' : 'Allow photos for Durar first.');
      const options: ImagePicker.ImagePickerOptions = {mediaTypes: ['images'], quality: 0.5, base64: true, exif: false};
      const result = from === 'camera' ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
      if (result.canceled || !result.assets[0]?.base64) return;
      setBusy(kind);
      const r = await uploadProof(a.name, kind, result.assets[0].base64);
      if (r.refused.length) Alert.alert('Not uploaded', r.refused.join('\n'));
      else if (!r.sent) Alert.alert('Saved on this phone', 'The photo goes to ERP by itself when the network is back. Keep the app installed until then.');
      else Alert.alert('Uploaded', PHOTO_TEXT[kind].saved);
    } catch (e: any) {
      logError('upload', e, {what: 'delivery note proof', name: a.name, kind});
      Alert.alert('Not saved', e?.message || 'The photo could not be saved on this phone. Try again.');
    } finally {
      setBusy(null);
    }
  }
  const askPhoto = (kind: Exclude<ProofKind, StepPhoto>) =>
    Alert.alert(kind, PHOTO_TEXT[kind].ask, [
      {text: 'Cancel', style: 'cancel'},
      {text: 'Choose photo', onPress: () => photo(kind, 'library')},
      {text: 'Take photo', onPress: () => photo(kind, 'camera')},
    ]);

  const Row = ({label, value, warn}: {label: string; value?: string | null; warn?: boolean}) =>
    value ? (
      <View style={styles.row}>
        <Text style={styles.label}>{label}</Text>
        <Text selectable style={[styles.value, warn && styles.red]}>{value}</Text>
      </View>
    ) : null;
  const Contact = ({label, name, phone}: {label: string; name?: string | null; phone?: string | null}) =>
    name || phone ? (
      <Pressable disabled={!phone} onPress={() => Linking.openURL(tel(phone))} style={styles.contact} accessibilityRole="button">
        <Text style={styles.contactText}>
          {label}: {[name, phone].filter(Boolean).join(' · ')}
        </Text>
        {phone ? <Ionicons name="call-outline" size={14} color={BRAND.accent} /> : null}
      </Pressable>
    ) : null;

  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <Ionicons name={driverCard ? 'car' : 'cube-outline'} size={16} color={BRAND.accent} />
        <Text style={styles.title}>{driverCard ? `Delivery for ${a.driver?.name || 'driver'}` : 'Delivery note'}</Text>
        <Text style={[styles.badge, badgeTone]}>{a.state}</Text>
        {onFold ? <FoldButton onPress={onFold} label="Fold the card" /> : null}
      </View>
      <Text selectable style={styles.ref}>
        {[a.name, a.vehicle, a.date ? stamp(a.date + ' 00:00').replace(/ 00:00$/, '') : ''].filter(Boolean).join(' · ')}
      </Text>

      <Row label="Customer" value={a.customer} />
      {!driverCard ? <Row label="Sales order" value={(a.salesOrders || []).join(', ')} /> : null}
      <Row label={driverCard ? 'Pick up from' : 'Warehouse'} value={a.warehouse} />
      <Row label="Delivery by" value={[a.deliveryBy, driverCard ? '' : a.driver?.name].filter(Boolean).join(' · ')} />
      <Row label="Total weight" value={kg(a.totalWeight)} />
      {!driverCard ? <Row label="Salesperson" value={a.salesperson} /> : null}
      {!driverCard ? <Row label="Payment" value={[a.payment?.mode, a.payment?.terms].filter(Boolean).join(' · ')} /> : null}
      {!driverCard && invoice ? (
        <Pressable
          disabled={!(a.invoices || []).length}
          onPress={() => openPdf('invoice', ((a.invoices || []).find(i => i.submitted) || (a.invoices || [])[0]).name)}
          style={[styles.notice, invoice.warn ? styles.noticeWarn : styles.noticeOk]}>
          <Ionicons name={invoice.warn ? 'warning-outline' : 'receipt-outline'} size={14} color={invoice.warn ? '#b54708' : '#067647'} />
          <Text style={[styles.noticeText, {color: invoice.warn ? '#b54708' : '#067647'}]}>{invoice.text}</Text>
        </Pressable>
      ) : null}

      {!driverCard && lines.length ? (
        <View style={styles.items}>
          <Text style={styles.section}>Items (no prices)</Text>
          {lines.slice(0, 5).map((l, i) => (
            <View key={i} style={styles.itemRow}>
              <Text style={styles.itemName} numberOfLines={1}>
                {[l.code, l.name].filter(Boolean).join(' · ')}
              </Text>
              <Text style={styles.itemQty}>
                {l.qty} {l.uom || ''}
                {l.kg ? ` · ${kg(l.kg)}` : ''}
              </Text>
            </View>
          ))}
          {(a.lineCount || lines.length) > 5 ? (
            <Pressable onPress={() => setItems(true)}>
              <Text style={styles.link}>All {a.lineCount || lines.length} items</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {driverCard && a.site ? (
        <View style={styles.site}>
          <Text style={styles.section}>Deliver to{a.site.project ? ` · ${a.site.project}` : ''}</Text>
          {a.site.address ? <Text selectable style={styles.value}>{a.site.address}</Text> : null}
          <Contact label="Site in-charge" name={a.site.contact} phone={a.site.mobile} />
          <Contact label="Customer warehouse" name={a.site.warehouseContact} phone={a.site.warehouseMobile} />
          {maps ? (
            <Pressable onPress={() => Linking.openURL(maps)} style={styles.contact} accessibilityRole="link">
              <Ionicons name="location-outline" size={14} color={BRAND.accent} />
              <Text style={styles.link}>Open site on map</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {driverCard || (a.trip || []).length ? (
        <View style={styles.trip}>
          <Text style={styles.section}>{driverCard ? 'Trip (photo, time and place are saved with each step)' : 'Trip'}</Text>
          {STEPS.filter(step => driverCard || (a.trip || []).some(t => t.step === step)).map(step => {
            const inErp = (a.trip || []).filter(t => t.step === step).pop();
            const onPhone = waiting.find(t => t.step === step);
            const pic = proofOf(a, stepPhoto(step));
            const picWaiting = photosWaiting.some(p => p.kind === stepPhoto(step));
            return (
              <View key={step} style={styles.stepRow}>
                <Ionicons
                  name={inErp ? 'checkmark-circle' : onPhone ? 'time-outline' : 'ellipse-outline'}
                  size={16}
                  color={inErp ? '#067647' : onPhone ? '#b54708' : BRAND.muted}
                />
                <Text style={styles.stepName}>{step}</Text>
                <Text style={styles.stepAt}>
                  {inErp ? `${stamp(inErp.at)}${inErp.lat ? ' · location saved' : ''}` : onPhone ? `${stamp(onPhone.at)} · waiting for network` : ''}
                  {inErp && picWaiting ? ' · photo waiting' : ''}
                </Text>
                {pic ? (
                  <Pressable onPress={() => openPhoto(pic)} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Open ${step} photo`}>
                    <Text style={styles.link}>View</Text>
                  </Pressable>
                ) : null}
              </View>
            );
          })}
          {driverCard && (waiting.length || photosWaiting.length) ? (
            <Text style={styles.warnText}>No network: saved on this phone, sent by itself when the network is back.</Text>
          ) : null}
        </View>
      ) : null}

      {!driverCard
        ? loads.map(({kind, inErp, onPhone}) =>
            onPhone ? (
              <Text key={kind} style={styles.proof}>{`${kind}: saved on this phone ${stamp(onPhone.at)}, waiting for network`}</Text>
            ) : inErp ? (
              <PhotoLine key={kind} p={inErp} />
            ) : null,
          )
        : null}
      {signed ? (
        <PhotoLine p={signed} />
      ) : !driverCard ? (
        <Text style={styles.proof}>
          {signedWaiting
            ? `Signed delivery note: saved on this phone ${stamp(signedWaiting.at)}, waiting for network`
            : 'Signed delivery note: not uploaded yet'}
        </Text>
      ) : null}
      {delivered ? (
        <PhotoLine p={delivered} />
      ) : driverCard && deliveredWaiting ? (
        <Text style={styles.proof}>{`Delivered photo saved on this phone ${stamp(deliveredWaiting.at)}, waiting for network`}</Text>
      ) : null}

      <View style={styles.chips}>
        {driverCard ? null : (
          <Pressable style={styles.chip} onPress={() => openPdf('dn', a.name)} accessibilityRole="button">
            {busy === 'pdf' ? <ActivityIndicator size="small" color={BRAND.accent} /> : <Text style={styles.chipText}>PDF</Text>}
          </Pressable>
        )}
        {driverCard && lines.length ? (
          <Pressable style={styles.chip} onPress={() => setItems(true)} accessibilityRole="button">
            <Text style={styles.chipText}>Items</Text>
          </Pressable>
        ) : null}
        <Pressable style={styles.chip} onPress={() => Linking.openURL(erpDocUrl('Delivery Note', a.name)).catch(() => {})} accessibilityRole="link">
          <Text style={styles.chipText}>Open in ERP</Text>
        </Pressable>
      </View>

      <View style={styles.actions}>
        {busy && busy !== 'pdf' && busy !== 'view' ? (
          <ActivityIndicator color={BRAND.accent} />
        ) : driverCard ? (
          <>
            {next ? (
              <Pressable style={styles.button} onPress={() => confirmTap(next)} accessibilityRole="button">
                <Text style={styles.buttonText}>{next}</Text>
              </Pressable>
            ) : null}
            {atSite && !delivered && !deliveredWaiting ? (
              <Pressable style={[styles.button, styles.secondary]} onPress={() => askPhoto('Delivered photo')} accessibilityRole="button">
                <Text style={[styles.buttonText, styles.secondaryText]}>Upload delivered photo</Text>
              </Pressable>
            ) : null}
          </>
        ) : (
          <>
            {loads.filter(l => l.kind === 'Loaded photo').map(({kind, inErp, onPhone}) => (
              <Pressable key={kind} style={[styles.button, styles.secondary]} onPress={() => askPhoto(kind)} accessibilityRole="button">
                <Text style={[styles.buttonText, styles.secondaryText]}>{inErp || onPhone ? `${kind} again` : `Upload ${kind.toLowerCase()}`}</Text>
              </Pressable>
            ))}
            <Pressable style={[styles.button, signed && styles.secondary]} onPress={() => askPhoto('Signed delivery note')} accessibilityRole="button">
              <Text style={[styles.buttonText, signed && styles.secondaryText]}>{signed ? 'Signed delivery note again' : 'Upload signed delivery note'}</Text>
            </Pressable>
          </>
        )}
      </View>

      <Modal visible={items} animationType="slide" transparent onRequestClose={() => setItems(false)}>
        <Pressable style={styles.backdrop} onPress={() => setItems(false)}>
          <Pressable style={styles.sheet} onPress={() => {}}>
            <View style={styles.sheetHead}>
              <Text style={styles.sheetTitle}>Items · {a.name}</Text>
              <Pressable onPress={() => setItems(false)} hitSlop={10} accessibilityLabel="Close">
                <Ionicons name="close" size={24} color={BRAND.text} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.sheetBody}>
              {lines.map((l, i) => (
                <View key={i} style={styles.itemRow}>
                  <Text style={styles.itemName}>{[l.code, l.name].filter(Boolean).join(' · ')}</Text>
                  <Text style={styles.itemQty}>
                    {l.qty} {l.uom || ''}
                    {l.kg ? ` · ${kg(l.kg)}` : ''}
                  </Text>
                </View>
              ))}
              {(a.lineCount || 0) > lines.length ? <Text style={styles.muted}>{(a.lineCount || 0) - lines.length} more in ERP</Text> : null}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
      <Modal visible={!!shown} animationType="fade" onRequestClose={() => setShown(null)}>
        <GestureHandlerRootView style={styles.full}>
          <SafeAreaView style={styles.full}>
            <View style={styles.sheetHead}>
              <Text style={styles.sheetTitle}>
                {shown?.title} · {a.name}
              </Text>
              <Pressable onPress={() => setShown(null)} hitSlop={10} accessibilityLabel="Close">
                <Ionicons name="close" size={24} color={BRAND.text} />
              </Pressable>
            </View>
            {shown ? (
              <View style={styles.photoStage}>
                <ZoomableImage
                  url={shown.url}
                  onLoad={() => setShown(s => s && {...s, loaded: true})}
                  onError={() => {
                    setShown(null);
                    Alert.alert(shown.title, 'The photo could not open. Check the network and try again.');
                  }}
                />
                {shown.loaded ? null : <ActivityIndicator style={StyleSheet.absoluteFill} color="#fff" size="large" />}
              </View>
            ) : null}
          </SafeAreaView>
        </GestureHandlerRootView>
      </Modal>
      <Modal visible={!!pdf} animationType="slide" onRequestClose={() => setPdf(null)}>
        <SafeAreaView style={styles.full}>
          <View style={styles.sheetHead}>
            <Text style={styles.sheetTitle}>{pdf?.title}</Text>
            {pdf?.share ? <PdfActions path={pdf.page.path} name={a.name} /> : null}
            <Pressable onPress={() => setPdf(null)} hitSlop={10} accessibilityLabel="Close">
              <Ionicons name="close" size={24} color={BRAND.text} />
            </Pressable>
          </View>
          {pdf ? <Pdf page={pdf.page} /> : null}
        </SafeAreaView>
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
    alignSelf: 'center',
    width: '90%',
    direction: 'ltr',
  },
  cancelledCard: {borderColor: BRAND.danger},
  head: {flexDirection: 'row', alignItems: 'center', gap: 6},
  title: {flex: 1, fontWeight: '700', color: BRAND.text, fontSize: 14},
  badge: {fontSize: 11, color: BRAND.sub, backgroundColor: BRAND.bg, borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2, overflow: 'hidden'},
  ok: {color: '#067647', backgroundColor: '#dcfae6'},
  going: {color: '#1e3fae', backgroundColor: '#e0e8ff'},
  no: {color: BRAND.danger, backgroundColor: '#fee4e2'},
  ref: {color: BRAND.sub, fontSize: 12, marginTop: 2, marginBottom: 4},
  cancelText: {color: BRAND.danger, fontSize: 13, marginTop: 6, fontWeight: '600'},
  muted: {color: BRAND.muted, fontSize: 12, marginTop: 4},
  row: {flexDirection: 'row', gap: 8, marginTop: 4},
  label: {color: BRAND.muted, width: 92, fontSize: 13},
  value: {flex: 1, color: BRAND.text, fontSize: 13},
  red: {color: BRAND.danger},
  notice: {flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 8, padding: 8, marginTop: 8},
  noticeWarn: {backgroundColor: '#fffaeb'},
  noticeOk: {backgroundColor: '#ecfdf3'},
  noticeText: {flex: 1, fontSize: 12, fontWeight: '600'},
  section: {color: BRAND.text, fontWeight: '600', fontSize: 13, marginBottom: 4},
  items: {marginTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: BRAND.line, paddingTop: 8},
  itemRow: {flexDirection: 'row', gap: 8, paddingVertical: 3},
  itemName: {flex: 1, color: BRAND.text, fontSize: 12},
  itemQty: {color: BRAND.sub, fontSize: 12},
  link: {color: BRAND.accent, fontSize: 13, fontWeight: '600'},
  site: {marginTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: BRAND.line, paddingTop: 8, gap: 2},
  contact: {flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4},
  contactText: {color: BRAND.text, fontSize: 13},
  trip: {marginTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: BRAND.line, paddingTop: 8},
  stepRow: {flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 3},
  stepName: {color: BRAND.text, fontSize: 13, width: 104},
  stepAt: {flex: 1, color: BRAND.sub, fontSize: 12},
  warnText: {color: '#b54708', fontSize: 12, marginTop: 4},
  proof: {marginTop: 10, color: '#b54708', fontSize: 12, fontWeight: '600'},
  proofOk: {color: '#067647'},
  photoLine: {flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8, minHeight: 32},
  photoText: {flex: 1, marginTop: 0},
  photoStage: {flex: 1, backgroundColor: '#000', overflow: 'hidden'},
  chips: {flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10},
  chip: {borderWidth: 1, borderColor: BRAND.accent, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 5, minWidth: 54, alignItems: 'center'},
  chipText: {color: BRAND.accent, fontSize: 12, fontWeight: '600'},
  actions: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10},
  button: {backgroundColor: BRAND.accent, borderRadius: 18, paddingHorizontal: 18, paddingVertical: 8},
  buttonText: {color: '#fff', fontWeight: '600'},
  secondary: {backgroundColor: 'transparent', borderWidth: 1, borderColor: BRAND.accent},
  secondaryText: {color: BRAND.accent},
  backdrop: {flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'flex-end'},
  sheet: {backgroundColor: BRAND.card, borderTopLeftRadius: 16, borderTopRightRadius: 16, maxHeight: '80%'},
  sheetHead: {flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: BRAND.line},
  sheetTitle: {flex: 1, fontWeight: '700', color: BRAND.text, fontSize: 15},
  sheetBody: {padding: 14},
  full: {flex: 1, backgroundColor: BRAND.card},
});
