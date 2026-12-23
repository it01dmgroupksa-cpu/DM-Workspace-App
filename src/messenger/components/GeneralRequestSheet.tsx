import React, {useEffect, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {dirStyle, fieldAlign, t} from '../i18n';
import {logError} from '../errorLog';
import {
  filledItems,
  requestTotal,
  riyals,
  requestProblem,
  sendGeneralRequest,
  type GeneralRequests,
  type RequestItem,
} from '../generalRequests';

type Row = {key: number; name: string; qty: string; unit: string; price: string};
const newId = () => `gr${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
const num = (s: string) => {
  const n = Number(String(s).replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

// New request: the General Request Form's fields, sent to ERP as the person. One client id per opening, so a
// retry after a dropped connection gets the same request back, never a second one.
export function GeneralRequestSheet({
  config,
  open,
  onClose,
}: {
  config: GeneralRequests;
  open: boolean;
  onClose: () => void;
}) {
  const [clientId, setClientId] = useState(newId);
  const [type, setType] = useState('General Requests');
  const [description, setDescription] = useState('');
  const [details, setDetails] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [photo, setPhoto] = useState<{uri: string; base64: string; name: string} | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  // What is folded open: the list of types, or one item's units.
  const [typesOpen, setTypesOpen] = useState(false);
  const [unitsFor, setUnitsFor] = useState<number | null>(null);
  const blank = (key: number): Row => ({key, name: '', qty: '1', unit: config.units[0] || 'Nos', price: ''});
  useEffect(() => {
    if (!open) return;
    setClientId(newId());
    setType(config.types.includes('General Requests') ? 'General Requests' : config.types[0]);
    setDescription('');
    setDetails('');
    setRows([blank(Date.now())]);
    setPhoto(null);
    setBusy(false);
    setProblem('');
    setTypesOpen(false);
    setUnitsFor(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  if (!open) return null;

  const edit = (key: number, change: Partial<Row>) => setRows(rs => rs.map(r => (r.key === key ? {...r, ...change} : r)));

  const items: RequestItem[] = filledItems(rows.map(r => ({name: r.name, qty: num(r.qty), unit: r.unit, price: num(r.price)})));
  const total = requestTotal(items);
  const wrong = problem ? requestProblem({description, items}) : null;
  // A row that stops the sending: no name or quantity (every row, when there is no item at all).
  const badRow = (r: Row) =>
    wrong === 'gr.need.items' && (!items.length || !!r.name.trim() || num(r.price) > 0) && (!r.name.trim() || !num(r.qty));
  const step = (r: Row, by: number) => edit(r.key, {qty: String(Math.max(1, Math.round((num(r.qty) + by) * 1000) / 1000))});
  // Something typed is not thrown away by a stray tap.
  function leave() {
    if (busy) return;
    if (!description.trim() && !details.trim() && !items.length && !photo) return onClose();
    Alert.alert(t('gr.discard'), t('gr.discard.body'), [
      {text: t('gr.discard.keep'), style: 'cancel'},
      {text: t('gr.discard.yes'), style: 'destructive', onPress: onClose},
    ]);
  }

  async function pick(from: 'camera' | 'library') {
    try {
      const allowed =
        from === 'camera' ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!allowed.granted) return Alert.alert(t('gr.photo'), t(from === 'camera' ? 'gr.photo.camera' : 'gr.photo.library'));
      const options: ImagePicker.ImagePickerOptions = {mediaTypes: ['images'], quality: 0.5, base64: true, exif: false};
      const result = from === 'camera' ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
      const a = result.canceled ? null : result.assets[0];
      if (!a?.base64) return;
      setPhoto({uri: a.uri, base64: a.base64, name: `request-${Date.now()}.jpg`});
    } catch (e: any) {
      logError('upload', e, {what: 'general request photo'});
      Alert.alert(t('gr.photo'), e?.message || String(e));
    }
  }
  const askPhoto = () =>
    Alert.alert(t('gr.photo'), '', [
      {text: t('cancel'), style: 'cancel'},
      {text: t('gr.photo.choose'), onPress: () => pick('library')},
      {text: t('gr.photo.take'), onPress: () => pick('camera')},
    ]);

  async function send() {
    if (busy) return;
    const missing = requestProblem({description, items});
    if (missing) return setProblem(t(missing));
    setProblem('');
    setBusy(true);
    try {
      const r = await sendGeneralRequest({clientId, type, description, details, items, photo});
      onClose();
      Alert.alert(t('gr.sent'), t('gr.sent.body', {name: r.name}));
    } catch (e: any) {
      setProblem(e?.message || t('gr.failed'));
      setBusy(false);
    }
  }

  return (
    <Modal visible transparent animationType="slide" onRequestClose={leave}>
      <KeyboardAvoidingView style={[styles.backdrop, dirStyle()]} behavior="padding">
        <View style={styles.card}>
          <View style={styles.head}>
            <Text style={styles.title}>{t('gr.title')}</Text>
            <Pressable onPress={leave} disabled={busy} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('close')}>
              <Ionicons name="close" size={24} color={BRAND.sub} />
            </Pressable>
          </View>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            <Text style={styles.label}>{t('gr.type')}</Text>
            <Pressable
              style={[styles.box, styles.select]}
              onPress={() => setTypesOpen(o => !o)}
              accessibilityRole="button"
              accessibilityLabel={`${t('gr.type')}: ${type}`}
              accessibilityState={{expanded: typesOpen}}>
              <Text style={styles.value}>{type}</Text>
              <Ionicons name={typesOpen ? 'chevron-up' : 'chevron-down'} size={18} color={BRAND.sub} />
            </Pressable>
            {typesOpen ? (
              <View style={styles.list}>
                {config.types.map(x => (
                  <Pressable
                    key={x}
                    style={[styles.option, type === x && styles.optionOn]}
                    onPress={() => {
                      setType(x);
                      setTypesOpen(false);
                    }}
                    accessibilityRole="radio"
                    accessibilityState={{checked: type === x}}>
                    <Text style={[styles.value, type === x && styles.on]}>{x}</Text>
                    {type === x ? <Ionicons name="checkmark" size={18} color={BRAND.accent} /> : null}
                  </Pressable>
                ))}
              </View>
            ) : null}
            <Text style={styles.label}>{t('gr.description')}</Text>
            <TextInput
              style={[styles.box, fieldAlign(description), wrong === 'gr.need.description' && styles.bad]}
              value={description}
              onChangeText={setDescription}
              maxLength={140}
              placeholder={t('gr.description.eg')}
              placeholderTextColor={BRAND.muted}
              accessibilityLabel={t('gr.description')}
            />
            <Text style={styles.label}>{t('gr.details')}</Text>
            <TextInput
              style={[styles.box, styles.multi, fieldAlign(details)]}
              value={details}
              onChangeText={setDetails}
              maxLength={2000}
              multiline
              accessibilityLabel={t('gr.details')}
            />
            <Text style={styles.section}>{t('gr.items')}</Text>
            <Text style={styles.hint}>{t('gr.price.hint')}</Text>
            {rows.map((r, i) => (
              <View key={r.key} style={[styles.item, badRow(r) && styles.bad]}>
                <View style={styles.line}>
                  <Text style={styles.small}>{t('gr.item.n', {n: i + 1})}</Text>
                  {rows.length > 1 ? (
                    <Pressable
                      onPress={() => setRows(rs => rs.filter(x => x.key !== r.key))}
                      hitSlop={10}
                      accessibilityRole="button"
                      accessibilityLabel={`${t('gr.remove')} ${t('gr.item.n', {n: i + 1})}`}>
                      <Ionicons name="trash-outline" size={19} color={BRAND.muted} />
                    </Pressable>
                  ) : null}
                </View>
                <TextInput
                  style={[styles.box, fieldAlign(r.name)]}
                  value={r.name}
                  onChangeText={name => edit(r.key, {name})}
                  placeholder={t('gr.item.eg')}
                  placeholderTextColor={BRAND.muted}
                  maxLength={140}
                  accessibilityLabel={t('gr.item.n', {n: i + 1})}
                />
                <View style={styles.pair}>
                  <View style={styles.half}>
                    <Text style={styles.small}>{t('gr.qty')}</Text>
                    <View style={[styles.box, styles.stepper]}>
                      <Pressable style={styles.step} onPress={() => step(r, -1)} accessibilityRole="button" accessibilityLabel={t('gr.qty.less')}>
                        <Ionicons name="remove" size={20} color={BRAND.accent} />
                      </Pressable>
                      <TextInput
                        style={styles.qty}
                        value={r.qty}
                        onChangeText={qty => edit(r.key, {qty})}
                        keyboardType="decimal-pad"
                        selectTextOnFocus
                        accessibilityLabel={t('gr.qty')}
                      />
                      <Pressable style={styles.step} onPress={() => step(r, 1)} accessibilityRole="button" accessibilityLabel={t('gr.qty.more')}>
                        <Ionicons name="add" size={20} color={BRAND.accent} />
                      </Pressable>
                    </View>
                  </View>
                  <View style={styles.half}>
                    <Text style={styles.small}>{t('gr.unit')}</Text>
                    <Pressable
                      style={[styles.box, styles.select]}
                      onPress={() => setUnitsFor(k => (k === r.key ? null : r.key))}
                      accessibilityRole="button"
                      accessibilityLabel={`${t('gr.unit')}: ${r.unit}`}
                      accessibilityState={{expanded: unitsFor === r.key}}>
                      <Text style={styles.value}>{r.unit}</Text>
                      <Ionicons name={unitsFor === r.key ? 'chevron-up' : 'chevron-down'} size={18} color={BRAND.sub} />
                    </Pressable>
                  </View>
                </View>
                {unitsFor === r.key ? (
                  <View style={styles.chips}>
                    {config.units.map(u => (
                      <Pressable
                        key={u}
                        style={[styles.chip, r.unit === u && styles.chipOn]}
                        onPress={() => {
                          edit(r.key, {unit: u});
                          setUnitsFor(null);
                        }}
                        accessibilityRole="radio"
                        accessibilityState={{checked: r.unit === u}}>
                        <Text style={[styles.chipText, r.unit === u && styles.on]}>{u}</Text>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
                <View>
                  <Text style={styles.small}>{t('gr.price')}</Text>
                  <TextInput
                    style={styles.box}
                    value={r.price}
                    onChangeText={price => edit(r.key, {price})}
                    keyboardType="decimal-pad"
                    placeholder="0.00"
                    placeholderTextColor={BRAND.muted}
                    accessibilityLabel={t('gr.price')}
                  />
                </View>
              </View>
            ))}
            {rows.length < 20 ? (
              <Pressable style={styles.add} onPress={() => setRows(rs => [...rs, blank(Date.now())])} accessibilityRole="button">
                <Ionicons name="add" size={19} color={BRAND.accent} />
                <Text style={styles.addText}>{t('gr.add.item')}</Text>
              </Pressable>
            ) : null}
            <View style={styles.photo}>
              <Pressable style={styles.photoPick} onPress={askPhoto} accessibilityRole="button">
                {photo ? <Image source={{uri: photo.uri}} style={styles.thumb} /> : <Ionicons name="camera-outline" size={24} color={BRAND.accent} />}
                <Text style={styles.addText}>{photo ? t('gr.photo.change') : t('gr.photo.add')}</Text>
              </Pressable>
              {photo ? (
                <Pressable onPress={() => setPhoto(null)} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('gr.photo.remove')}>
                  <Ionicons name="trash-outline" size={20} color={BRAND.muted} />
                </Pressable>
              ) : null}
            </View>
          </ScrollView>
          <View style={styles.foot}>
            {problem ? <Text style={styles.problem}>{problem}</Text> : null}
            {total > 0 ? (
              <View style={styles.line}>
                <Text style={styles.totalLabel}>{t('gr.total')}</Text>
                <Text style={styles.total}>{t('gr.sar', {n: riyals(total)})}</Text>
              </View>
            ) : null}
            <Pressable style={[styles.send, busy && styles.sending]} onPress={send} disabled={busy} accessibilityRole="button">
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.sendText}>{t('gr.send')}</Text>}
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end', paddingTop: 48},
  card: {backgroundColor: '#fff', borderTopLeftRadius: 18, borderTopRightRadius: 18, flexShrink: 1},
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: BRAND.line,
  },
  title: {fontSize: 18, fontWeight: '700', color: BRAND.text},
  scroll: {flexGrow: 0, flexShrink: 1},
  body: {paddingHorizontal: 18, paddingBottom: 16},
  label: {fontSize: 13.5, fontWeight: '600', color: BRAND.sub, marginTop: 16, marginBottom: 6},
  section: {fontSize: 16, fontWeight: '700', color: BRAND.text, marginTop: 22},
  hint: {fontSize: 13, color: BRAND.sub, marginTop: 2},
  small: {fontSize: 12.5, fontWeight: '600', color: BRAND.sub, marginBottom: 4},
  box: {
    borderWidth: 1,
    borderColor: '#d5dbe1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 46,
    fontSize: 16,
    color: BRAND.text,
    backgroundColor: '#fff',
  },
  multi: {minHeight: 76, textAlignVertical: 'top'},
  bad: {borderColor: BRAND.danger},
  select: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8},
  value: {fontSize: 16, color: BRAND.text, flexShrink: 1},
  on: {color: BRAND.accent, fontWeight: '700'},
  list: {borderWidth: 1, borderColor: BRAND.line, borderRadius: 10, marginTop: 6, overflow: 'hidden'},
  option: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingHorizontal: 12, minHeight: 46},
  optionOn: {backgroundColor: BRAND.accentSoft},
  item: {gap: 10, padding: 12, marginTop: 10, borderRadius: 12, borderWidth: 1, borderColor: BRAND.line, backgroundColor: BRAND.bg},
  line: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  pair: {flexDirection: 'row', gap: 10},
  half: {flex: 1},
  stepper: {flexDirection: 'row', alignItems: 'center', paddingHorizontal: 0, paddingVertical: 0},
  step: {width: 44, height: 44, alignItems: 'center', justifyContent: 'center'},
  qty: {flex: 1, minWidth: 0, fontSize: 16, color: BRAND.text, textAlign: 'center', paddingVertical: 0, paddingHorizontal: 0},
  chips: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  chip: {borderWidth: 1, borderColor: '#d5dbe1', borderRadius: 18, paddingHorizontal: 14, paddingVertical: 8, backgroundColor: '#fff'},
  chipOn: {borderColor: BRAND.accent, backgroundColor: BRAND.accentSoft},
  chipText: {fontSize: 14, color: BRAND.text},
  add: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 46,
    marginTop: 10,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: BRAND.accent,
    borderRadius: 12,
  },
  addText: {fontSize: 15, fontWeight: '600', color: BRAND.accent},
  photo: {flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 16},
  photoPick: {flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48},
  thumb: {width: 52, height: 52, borderRadius: 8},
  foot: {gap: 10, paddingHorizontal: 18, paddingTop: 12, paddingBottom: 24, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: BRAND.line},
  problem: {color: BRAND.danger, fontSize: 14},
  totalLabel: {fontSize: 14.5, color: BRAND.sub},
  total: {fontSize: 17, fontWeight: '700', color: BRAND.text},
  send: {backgroundColor: BRAND.accent, borderRadius: 12, minHeight: 50, alignItems: 'center', justifyContent: 'center'},
  sending: {opacity: 0.7},
  sendText: {fontSize: 16, fontWeight: '700', color: '#fff'},
});
