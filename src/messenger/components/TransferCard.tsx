import React, {useState} from 'react';
import {ActivityIndicator, Alert, Linking, Modal, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {deliveryFileUrl, kg, stamp, type TransferCardData} from '../deliveries';
import {loadErpPdfViewer} from '../downloads';
import {erpDocUrl} from '../documents';
import type {Message} from '../types';
import {Pdf} from './MediaViewer';
import {PdfActions} from './PdfActions';

const SHORT = 5;

// A Material Transfer (ERP Stock Entry) from Durar Assistant, in the Dispatch groups of the stores it leaves and goes
// to (the panel's lib/deliveries/transfers.ts). Read only: the route, items without prices and the PDF, which opens
// for everyone in the group. A cancelled one shows only that it was cancelled.
export function TransferCard({m}: {m: Message}) {
  const a = m.approval as unknown as TransferCardData;
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState<{html: string; baseUrl: string; file: string} | null>(null);

  if (a.state === 'Cancelled')
    return (
      <View style={[styles.card, styles.cancelled]}>
        <View style={styles.head}>
          <Ionicons name="close-circle" size={16} color={BRAND.danger} />
          <Text style={styles.title}>Material transfer {a.name}</Text>
          <Text style={[styles.badge, styles.no]}>Cancelled</Text>
        </View>
        <Text style={styles.cancelText}>This material transfer was cancelled in ERP. Do not load or receive it.</Text>
        {a.cancelled?.by ? <Text style={styles.muted}>{['Cancelled by ' + a.cancelled.by, a.cancelled.at ? stamp(a.cancelled.at) : ''].filter(Boolean).join(' · ')}</Text> : null}
      </View>
    );

  const from = a.from || [];
  const to = a.to || [];
  const lines = a.lines || [];
  const count = a.lineCount || lines.length;
  // One route is already on top; several are shown item by item.
  const routes = from.length > 1 || to.length > 1;

  async function openPdf() {
    if (busy) return;
    setBusy(true);
    try {
      const shown = await loadErpPdfViewer(await deliveryFileUrl(m.id), a.name, 'en');
      if (shown) setPage(shown);
      else Alert.alert('PDF', 'The material transfer PDF could not open. Try again.');
    } catch (e: any) {
      Alert.alert('PDF', e?.message || 'The PDF could not open. Try again.');
    } finally {
      setBusy(false);
    }
  }
  const row = (label: string, value?: string | null) =>
    value ? (
      <View style={styles.row}>
        <Text style={styles.label}>{label}</Text>
        <Text selectable style={styles.value}>{value}</Text>
      </View>
    ) : null;
  const items = (list: typeof lines) =>
    list.map((l, i) => (
      <View key={i} style={styles.itemRow}>
        <View style={styles.item}>
          <Text style={styles.itemName}>{[l.code, l.name].filter(Boolean).join(' · ')}</Text>
          {routes ? <Text style={styles.route}>{[l.from, l.to].filter(Boolean).join(' → ')}</Text> : null}
        </View>
        <Text style={styles.itemQty}>{[`${l.qty} ${l.uom || ''}`.trim(), kg(l.kg)].filter(Boolean).join(' · ')}</Text>
      </View>
    ));

  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <Ionicons name="swap-horizontal" size={16} color={BRAND.accent} />
        <Text style={styles.title}>Material transfer</Text>
        <Text style={styles.badge}>{a.state}</Text>
      </View>
      <Text selectable style={styles.ref}>{[a.name, a.date ? stamp(a.date + ' 00:00').replace(/ 00:00$/, '') : ''].filter(Boolean).join(' · ')}</Text>
      {row('From', from.join(', '))}
      {row('To', to.join(', '))}
      {row('Vehicle', [a.vehicleType, a.vehicle].filter(Boolean).join(' · '))}
      {row('Total weight', kg(a.totalWeight))}
      {row('Prepared by', a.preparedBy)}
      {row('Remarks', a.remarks)}
      {lines.length ? (
        <View style={styles.items}>
          <Text style={styles.section}>Items (no prices)</Text>
          {items(lines.slice(0, SHORT))}
          {count > SHORT ? (
            <Pressable onPress={() => setAll(true)} accessibilityRole="button">
              <Text style={styles.link}>All {count} items</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      <View style={styles.chips}>
        <Pressable style={styles.chip} onPress={openPdf} accessibilityRole="button" accessibilityLabel="Open the PDF">
          {busy ? <ActivityIndicator size="small" color={BRAND.accent} /> : <Text style={styles.chipText}>PDF</Text>}
        </Pressable>
        <Pressable style={styles.chip} onPress={() => Linking.openURL(erpDocUrl('Stock Entry', a.name)).catch(() => {})} accessibilityRole="link">
          <Text style={styles.chipText}>Open in ERP</Text>
        </Pressable>
      </View>

      <Modal visible={all} animationType="slide" transparent onRequestClose={() => setAll(false)}>
        <Pressable style={styles.backdrop} onPress={() => setAll(false)}>
          <Pressable style={styles.sheet} onPress={() => {}}>
            <View style={styles.sheetHead}>
              <Text style={styles.sheetTitle}>Items · {a.name}</Text>
              <Pressable onPress={() => setAll(false)} hitSlop={10} accessibilityLabel="Close">
                <Ionicons name="close" size={24} color={BRAND.text} />
              </Pressable>
            </View>
            <ScrollView contentContainerStyle={styles.sheetBody}>
              {items(lines)}
              {count > lines.length ? <Text style={styles.muted}>{count - lines.length} more in ERP</Text> : null}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
      <Modal visible={!!page} animationType="slide" onRequestClose={() => setPage(null)}>
        <SafeAreaView style={styles.full}>
          <View style={styles.sheetHead}>
            <Text style={styles.sheetTitle}>Material transfer {a.name}</Text>
            {page ? <PdfActions path={page.file} name={a.name} /> : null}
            <Pressable onPress={() => setPage(null)} hitSlop={10} accessibilityLabel="Close">
              <Ionicons name="close" size={24} color={BRAND.text} />
            </Pressable>
          </View>
          {page ? <Pdf page={page} /> : null}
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
  cancelled: {borderColor: BRAND.danger},
  head: {flexDirection: 'row', alignItems: 'center', gap: 6},
  title: {flex: 1, fontWeight: '700', color: BRAND.text, fontSize: 14},
  badge: {fontSize: 11, color: BRAND.sub, backgroundColor: BRAND.bg, borderRadius: 8, paddingHorizontal: 6, paddingVertical: 2, overflow: 'hidden'},
  no: {color: BRAND.danger, backgroundColor: '#fee4e2'},
  ref: {color: BRAND.sub, fontSize: 12, marginTop: 2, marginBottom: 4},
  cancelText: {color: BRAND.danger, fontSize: 13, marginTop: 6, fontWeight: '600'},
  muted: {color: BRAND.muted, fontSize: 12, marginTop: 4},
  row: {flexDirection: 'row', gap: 8, marginTop: 4},
  label: {color: BRAND.muted, width: 92, fontSize: 13},
  value: {flex: 1, color: BRAND.text, fontSize: 13},
  items: {marginTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: BRAND.line, paddingTop: 8},
  section: {color: BRAND.text, fontWeight: '600', fontSize: 13, marginBottom: 4},
  itemRow: {flexDirection: 'row', gap: 8, paddingVertical: 3},
  item: {flex: 1},
  itemName: {color: BRAND.text, fontSize: 12},
  route: {color: BRAND.muted, fontSize: 11},
  itemQty: {color: BRAND.sub, fontSize: 12},
  link: {color: BRAND.accent, fontSize: 13, fontWeight: '600'},
  chips: {flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10},
  chip: {borderWidth: 1, borderColor: BRAND.accent, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 5, minWidth: 54, alignItems: 'center'},
  chipText: {color: BRAND.accent, fontSize: 12, fontWeight: '600'},
  backdrop: {flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'flex-end'},
  sheet: {backgroundColor: BRAND.card, borderTopLeftRadius: 16, borderTopRightRadius: 16, maxHeight: '80%'},
  sheetHead: {flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: BRAND.line},
  sheetTitle: {flex: 1, fontWeight: '700', color: BRAND.text, fontSize: 15},
  sheetBody: {padding: 14},
  full: {flex: 1, backgroundColor: BRAND.card},
});
