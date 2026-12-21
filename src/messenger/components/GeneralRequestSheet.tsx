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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  if (!open) return null;

  const edit = (key: number, change: Partial<Row>) => setRows(rs => rs.map(r => (r.key === key ? {...r, ...change} : r)));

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
    const items: RequestItem[] = filledItems(rows.map(r => ({name: r.name, qty: num(r.qty), unit: r.unit, price: num(r.price)})));
    const wrong = requestProblem({description, items});
    if (wrong) return setProblem(t(wrong));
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
    <Modal visible transparent animationType="fade" onRequestClose={() => !busy && onClose()}>
      <KeyboardAvoidingView style={[styles.backdrop, dirStyle()]} behavior="padding">
        <View style={styles.card}>
          <Text style={styles.title}>{t('gr.title')}</Text>
          <ScrollView style={{flexGrow: 0}} keyboardShouldPersistTaps="handled">
            <Text style={styles.label}>{t('gr.type')}</Text>
            <View style={styles.chips}>
              {config.types.map(x => (
                <Pressable
                  key={x}
                  style={[styles.chip, type === x && styles.chipOn]}
                  onPress={() => setType(x)}
                  accessibilityRole="radio"
                  accessibilityState={{checked: type === x}}>
                  <Text style={[styles.chipText, type === x && styles.chipTextOn]}>{x}</Text>
                </Pressable>
              ))}
            </View>
            <Text style={styles.label}>{t('gr.description')}</Text>
            <TextInput
              style={[styles.input, fieldAlign(description)]}
              value={description}
              onChangeText={setDescription}
              maxLength={140}
              placeholderTextColor={BRAND.muted}
            />
            <Text style={styles.label}>{t('gr.details')}</Text>
            <TextInput
              style={[styles.input, styles.multi, fieldAlign(details)]}
              value={details}
              onChangeText={setDetails}
              maxLength={2000}
              multiline
              placeholderTextColor={BRAND.muted}
            />
            <Text style={styles.label}>{t('gr.items')}</Text>
            {rows.map(r => (
              <View key={r.key} style={styles.item}>
                <View style={styles.itemTop}>
                  <TextInput
                    style={[styles.input, {flex: 1}, fieldAlign(r.name)]}
                    value={r.name}
                    onChangeText={name => edit(r.key, {name})}
                    placeholder={t('gr.item')}
                    placeholderTextColor={BRAND.muted}
                    maxLength={140}
                  />
                  {rows.length > 1 ? (
                    <Pressable onPress={() => setRows(rs => rs.filter(x => x.key !== r.key))} hitSlop={8} accessibilityLabel={t('gr.remove')}>
                      <Ionicons name="close-circle-outline" size={24} color={BRAND.muted} />
                    </Pressable>
                  ) : null}
                </View>
                <View style={styles.itemTop}>
                  <TextInput
                    style={[styles.input, styles.small]}
                    value={r.qty}
                    onChangeText={qty => edit(r.key, {qty})}
                    keyboardType="decimal-pad"
                    placeholder={t('gr.qty')}
                    placeholderTextColor={BRAND.muted}
                  />
                  <TextInput
                    style={[styles.input, {flex: 1}]}
                    value={r.price}
                    onChangeText={price => edit(r.key, {price})}
                    keyboardType="decimal-pad"
                    placeholder={t('gr.price')}
                    placeholderTextColor={BRAND.muted}
                  />
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.units}>
                  {config.units.map(u => (
                    <Pressable key={u} style={[styles.chip, r.unit === u && styles.chipOn]} onPress={() => edit(r.key, {unit: u})}>
                      <Text style={[styles.chipText, r.unit === u && styles.chipTextOn]}>{u}</Text>
                    </Pressable>
                  ))}
                </ScrollView>
              </View>
            ))}
            {rows.length < 20 ? (
              <Pressable style={styles.add} onPress={() => setRows(rs => [...rs, blank(Date.now())])}>
                <Ionicons name="add" size={18} color={BRAND.accent} />
                <Text style={styles.addText}>{t('gr.add.item')}</Text>
              </Pressable>
            ) : null}
            <Text style={styles.hint}>{t('gr.price.hint')}</Text>
            <Pressable style={styles.photo} onPress={askPhoto}>
              {photo ? <Image source={{uri: photo.uri}} style={styles.thumb} /> : <Ionicons name="camera-outline" size={22} color={BRAND.accent} />}
              <Text style={styles.addText}>{photo ? t('gr.photo.change') : t('gr.photo.add')}</Text>
              {photo ? (
                <Pressable onPress={() => setPhoto(null)} hitSlop={8} style={{marginStart: 'auto'}} accessibilityLabel={t('gr.remove')}>
                  <Ionicons name="trash-outline" size={20} color={BRAND.muted} />
                </Pressable>
              ) : null}
            </Pressable>
          </ScrollView>
          {problem ? <Text style={styles.problem}>{problem}</Text> : null}
          <View style={styles.buttons}>
            <Pressable style={styles.button} onPress={onClose} disabled={busy}>
              <Text style={styles.cancel}>{t('cancel')}</Text>
            </Pressable>
            <Pressable style={[styles.button, styles.send]} onPress={send} disabled={busy}>
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.sendText}>{t('gr.send')}</Text>}
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'center', padding: 16},
  card: {backgroundColor: '#fff', borderRadius: 14, padding: 16, gap: 8, maxHeight: '92%'},
  title: {fontSize: 18, fontWeight: '700', color: BRAND.text},
  label: {fontSize: 13, fontWeight: '700', color: BRAND.sub, marginTop: 10, marginBottom: 5},
  input: {
    borderWidth: 1,
    borderColor: BRAND.line,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 15,
    color: BRAND.text,
  },
  multi: {minHeight: 64, textAlignVertical: 'top'},
  small: {width: 80},
  chips: {flexDirection: 'row', flexWrap: 'wrap', gap: 6},
  chip: {borderWidth: 1, borderColor: BRAND.line, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 5},
  chipOn: {borderColor: BRAND.accent, backgroundColor: '#e8eefc'},
  chipText: {fontSize: 13, color: BRAND.text},
  chipTextOn: {color: BRAND.accent, fontWeight: '700'},
  item: {gap: 6, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: BRAND.line},
  itemTop: {flexDirection: 'row', alignItems: 'center', gap: 6},
  units: {gap: 6},
  add: {flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 10},
  addText: {fontSize: 14.5, fontWeight: '700', color: BRAND.accent},
  hint: {fontSize: 12.5, color: BRAND.sub},
  photo: {flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10},
  thumb: {width: 44, height: 44, borderRadius: 6},
  problem: {color: '#d92d20', fontSize: 13.5},
  buttons: {flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 4},
  button: {paddingHorizontal: 18, paddingVertical: 11, borderRadius: 10, minWidth: 90, alignItems: 'center'},
  cancel: {fontSize: 15, fontWeight: '600', color: BRAND.sub},
  send: {backgroundColor: BRAND.accent},
  sendText: {fontSize: 15, fontWeight: '700', color: '#fff'},
});
