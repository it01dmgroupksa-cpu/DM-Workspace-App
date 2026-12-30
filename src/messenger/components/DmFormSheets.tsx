import React, {useCallback, useEffect, useRef, useState} from 'react';
import {ActivityIndicator, Alert, Linking, Platform, Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {fieldAlign, formatDate, t} from '../i18n';
import {logError} from '../errorLog';
import {
  actOnForm,
  canCheck,
  checkForm,
  FILE_MAX,
  fieldShown,
  loadForms,
  missingFields,
  myForms,
  newFormId,
  readBase64,
  sendForm,
  withdrawForm,
  word,
  type DmForm,
  type FormAction,
  type FormField,
  type FormFile,
  type FormRow,
  type FormValues,
} from '../dmForms';
import {Sheet, styles} from './TicketSheets';

// The DM Forms bot's screens: New request (the form ERP describes) and My requests.

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dateOf = (s: string) => (s ? new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) : new Date());
const dayText = (s: string) => formatDate(dateOf(s), {weekday: 'short', day: 'numeric', month: 'short', year: 'numeric'});

// Empty until the person picks a day. iPhone then shows its own compact picker; Android opens its dialog.
function DateBox({label, value, start, onChange}: {label: string; value: string; start: string; onChange: (x: string) => void}) {
  const [open, setOpen] = useState(false);
  const picker = (
    <DateTimePicker
      value={dateOf(value || start)}
      mode="date"
      display={Platform.OS === 'ios' ? 'compact' : 'default'}
      onChange={(event, date) => {
        setOpen(false);
        if (date && event.type !== 'dismissed') onChange(iso(date));
      }}
    />
  );
  if (Platform.OS === 'ios' && value) return <View style={own.start}>{picker}</View>;
  return (
    <>
      <Pressable
        style={[styles.box, own.center]}
        onPress={() => (Platform.OS === 'ios' ? onChange(start || iso(new Date())) : setOpen(true))}
        accessibilityRole="button"
        accessibilityLabel={label}>
        <Text style={[styles.value, !value && own.hint]}>{value ? dayText(value) : t('df.date.choose')}</Text>
      </Pressable>
      {open ? picker : null}
    </>
  );
}

export function NewFormSheet({onClose}: {onClose: () => void}) {
  const [forms, setForms] = useState<DmForm[] | null>(null);
  const [form, setForm] = useState<DmForm | null>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let live = true;
    loadForms().then(
      f => {
        if (!live) return;
        setForms(f);
        if (f.length === 1 && !f[0].url) setForm(f[0]);
      },
      e => live && setProblem(e?.message || String(e)),
    );
    return () => {
      live = false;
    };
  }, []);
  if (form) return <OneForm key={form.id} form={form} onClose={onClose} onBack={forms && forms.length > 1 ? () => setForm(null) : undefined} />;
  return (
    <Sheet title={t('df.title')} onClose={onClose}>
      {problem ? <Text style={styles.problem}>{problem}</Text> : null}
      {!forms && !problem ? <ActivityIndicator style={styles.loading} color={BRAND.accent} /> : null}
      {forms?.map(f => (
        <Pressable
          key={f.id}
          style={styles.row}
          onPress={() => {
            if (!f.url) return setForm(f);
            Linking.openURL(f.url).then(onClose, e => setProblem(e?.message || String(e)));
          }}
          accessibilityRole="button">
          <Text style={styles.rowTitle}>{word(f, 'title')}</Text>
          {word(f, 'hint') ? <Text style={styles.small}>{word(f, 'hint')}</Text> : null}
        </Pressable>
      ))}
      {forms && !forms.length ? <Text style={styles.empty}>{t('df.noforms')}</Text> : null}
    </Sheet>
  );
}

// One form. One client id per opening, so a retry after a dropped connection never makes a second request.
function OneForm({form, onClose, onBack}: {form: DmForm; onClose: () => void; onBack?: () => void}) {
  const [clientId] = useState(newFormId);
  const [values, setValues] = useState<FormValues>(() => {
    const first: FormValues = {};
    for (const f of form.fields) if (f.type === 'choice' && f.options?.length === 1) first[f.key] = f.options[0].value;
    return first;
  });
  const [file, setFile] = useState<FormFile | null>(null);
  const [line, setLine] = useState<{ok: boolean; text: string} | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const set = (key: string, value: string | number) => {
    setValues(v => ({...v, [key]: value}));
    setProblem('');
  };

  // The line ERP works out (a leave's days and balance), shown right under the choices and dates it is about. Typing a reason doesn't ask again.
  const facts = JSON.stringify(form.fields.filter(f => ['choice', 'date', 'check', 'number'].includes(f.type)).map(f => values[f.key] ?? ''));
  const shown = form.fields.filter(f => fieldShown(f, values));
  const at = shown.reduce((n, f, i) => (['choice', 'date', 'check', 'number'].includes(f.type) ? i + 1 : n), 0);
  const latest = useRef(values);
  latest.current = values;
  useEffect(() => {
    setLine(null);
    if (!canCheck(form, latest.current)) return;
    let live = true;
    const timer = setTimeout(
      () =>
        checkForm(form, latest.current).then(
          r => live && setLine({ok: !!r.ok, text: word(r, 'text')}),
          e => live && setLine({ok: false, text: e?.message || String(e)}),
        ),
      400,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [form, facts]);

  // Something filled in is not thrown away by a stray tap.
  function leave(go: () => void) {
    if (busy) return;
    if (!file && !form.fields.some(f => (f.type === 'choice' ? (f.options?.length || 0) > 1 : true) && values[f.key])) return go();
    Alert.alert(t('df.discard'), t('gr.discard.body'), [
      {text: t('gr.discard.keep'), style: 'cancel'},
      {text: t('gr.discard.yes'), style: 'destructive', onPress: go},
    ]);
  }
  async function pick(from: 'camera' | 'library' | 'pdf') {
    try {
      if (from === 'pdf') {
        const r = await DocumentPicker.getDocumentAsync({type: 'application/pdf', copyToCacheDirectory: true});
        const a = r.canceled ? null : r.assets[0];
        if (!a) return;
        if ((a.size || 0) > FILE_MAX) return Alert.alert(t('df.file'), t('df.file.big'));
        return setFile({name: /\.pdf$/i.test(a.name) ? a.name : `${a.name}.pdf`, base64: await readBase64(a.uri)});
      }
      const allowed = from === 'camera' ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!allowed.granted) return Alert.alert(t('gr.photo'), t(from === 'camera' ? 'gr.photo.camera' : 'gr.photo.library'));
      const options: ImagePicker.ImagePickerOptions = {mediaTypes: ['images'], quality: 0.5, base64: true, exif: false};
      const result = from === 'camera' ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
      const a = result.canceled ? null : result.assets[0];
      if (a?.base64) setFile({name: `photo-${Date.now()}.jpg`, base64: a.base64});
    } catch (e: any) {
      logError('upload', e, {what: 'DM form file'});
      Alert.alert(t('df.file'), e?.message || String(e));
    }
  }
  // Android shows at most three buttons in an alert; a tap outside it cancels.
  const askFile = () =>
    Alert.alert(
      t('df.file'),
      '',
      [
        {text: t('df.file.pdf'), onPress: () => pick('pdf')},
        {text: t('gr.photo.choose'), onPress: () => pick('library')},
        {text: t('gr.photo.take'), onPress: () => pick('camera')},
        ...(Platform.OS === 'ios' ? [{text: t('cancel'), style: 'cancel' as const}] : []),
      ],
      {cancelable: true},
    );
  async function send() {
    if (busy) return;
    const missing = missingFields(form, values)[0];
    if (missing) return setProblem(t('df.need', {field: word(missing, 'label')}));
    setProblem('');
    setBusy(true);
    try {
      await sendForm(form, clientId, values, file);
      onClose();
      Alert.alert(t('df.sent'), t('df.sent.body'));
    } catch (e: any) {
      setProblem(e?.message || t('gr.failed'));
      setBusy(false);
    }
  }

  const input = (f: FormField) => {
    const label = word(f, 'label');
    const value = String(values[f.key] ?? '');
    if (f.type === 'choice')
      return (
        <View style={styles.chips}>
          {(f.options || []).map(o => (
            <Pressable
              key={o.value}
              style={[styles.chip, value === o.value && styles.chipOn]}
              onPress={() => set(f.key, o.value)}
              accessibilityRole="radio"
              accessibilityState={{checked: value === o.value}}>
              <Text style={[styles.chipText, value === o.value && styles.on]}>{word(o, 'label')}</Text>
            </Pressable>
          ))}
        </View>
      );
    if (f.type === 'date') {
      // The next date starts from the one before it: a leave's last day is on or after its first.
      const before = form.fields.slice(0, form.fields.indexOf(f)).reverse().find(x => x.type === 'date' && values[x.key]);
      return <DateBox label={label} value={value} start={before ? String(values[before.key]) : ''} onChange={x => set(f.key, x)} />;
    }
    if (f.type === 'file')
      return (
        <View style={own.file}>
          <Pressable style={styles.photoPick} onPress={askFile} accessibilityRole="button" accessibilityLabel={label}>
            <Ionicons name={file ? 'document-attach' : 'attach'} size={22} color={BRAND.accent} />
            <Text style={[styles.link, own.grow]} numberOfLines={1}>{file ? file.name : t('df.file.add')}</Text>
          </Pressable>
          {file ? (
            <Pressable onPress={() => setFile(null)} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('df.file.remove')}>
              <Ionicons name="close-circle" size={22} color={BRAND.muted} />
            </Pressable>
          ) : null}
        </View>
      );
    return (
      <TextInput
        style={[styles.box, f.type === 'longtext' && styles.multi, fieldAlign(value)]}
        value={value}
        onChangeText={x => set(f.key, x)}
        maxLength={f.type === 'longtext' ? 1000 : 140}
        multiline={f.type === 'longtext'}
        keyboardType={f.type === 'number' ? 'decimal-pad' : 'default'}
        accessibilityLabel={label}
      />
    );
  };

  return (
    <Sheet
      title={word(form, 'title')}
      onClose={() => leave(onClose)}
      onBack={onBack ? () => leave(onBack) : undefined}
      foot={
        <>
          {problem ? <Text style={styles.problem}>{problem}</Text> : null}
          <Pressable style={[styles.main, busy && styles.dim]} onPress={send} disabled={busy} accessibilityRole="button">
            {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.mainText}>{t('df.send')}</Text>}
          </Pressable>
        </>
      }>
      {word(form, 'hint') ? <Text style={[styles.small, own.top]}>{word(form, 'hint')}</Text> : null}
      {[...shown.slice(0, at), null, ...shown.slice(at)].map(f =>
        !f ? (
          line && <Text key="line" style={[own.line, line.ok ? own.ok : own.bad]}>{line.text}</Text>
        ) : f.type === 'check' ? (
          <Pressable
            key={f.key}
            style={own.check}
            onPress={() => set(f.key, values[f.key] ? 0 : 1)}
            accessibilityRole="checkbox"
            accessibilityState={{checked: !!values[f.key]}}>
            <Ionicons name={values[f.key] ? 'checkbox' : 'square-outline'} size={24} color={values[f.key] ? BRAND.accent : BRAND.muted} />
            <Text style={[styles.value, own.grow]}>{word(f, 'label')}</Text>
          </Pressable>
        ) : (
          <View key={f.key}>
            <Text style={styles.label}>{f.required ? word(f, 'label') : t('df.optional', {field: word(f, 'label')})}</Text>
            {input(f)}
            {word(f, 'help') ? <Text style={[styles.small, own.help]}>{word(f, 'help')}</Text> : null}
          </View>
        ),
      )}
    </Sheet>
  );
}

const TONES: Record<string, [string, string]> = {ok: ['#dff5e6', '#146c36'], bad: ['#fde7e4', '#a32a1c'], wait: ['#fff1d6', '#8a5300']};
const period = (r: FormRow) => (r.from ? (r.from === r.to ? dayText(r.from) : t('soa.period.range', {from: dayText(r.from), to: dayText(r.to)})) : '');

export function FormsSheet({onClose}: {onClose: () => void}) {
  const [rows, setRows] = useState<FormRow[] | null>(null);
  const [problem, setProblem] = useState('');
  const live = useRef(true);
  const load = useCallback(
    () =>
      myForms().then(
        r => {
          if (live.current) setRows(r);
        },
        e => {
          if (live.current) setProblem(e?.message || String(e));
        },
      ),
    [],
  );
  useEffect(() => {
    live.current = true;
    load();
    return () => {
      live.current = false;
    };
  }, [load]);
  // A row's own action; one with a question opens a box for the answer under the row.
  const [asking, setAsking] = useState<{name: string; action: FormAction} | null>(null);
  const [answer, setAnswer] = useState('');
  async function run(row: FormRow, action: FormAction, text = '') {
    setProblem('');
    try {
      await actOnForm(row, action.id, text);
      setAsking(null);
    } catch (e: any) {
      if (live.current) setProblem(e?.message || t('gr.failed'));
    }
    await load();
  }
  const withdraw = (row: FormRow) =>
    Alert.alert(t('df.withdraw.ask'), t('df.withdraw.body'), [
      {text: t('cancel'), style: 'cancel'},
      {
        text: t('df.withdraw'),
        style: 'destructive',
        onPress: async () => {
          setProblem('');
          try {
            await withdrawForm(row);
          } catch (e: any) {
            if (live.current) setProblem(e?.message || t('gr.failed'));
          }
          await load();
        },
      },
    ]);
  return (
    <Sheet title={t('df.mine')} onClose={onClose}>
      {problem ? <Text style={styles.problem}>{problem}</Text> : null}
      {!rows && !problem ? <ActivityIndicator style={styles.loading} color={BRAND.accent} /> : null}
      {rows?.map(r => {
        const [back, color] = TONES[r.tone] || ['#e9ecef', '#4a5560'];
        return (
          <View key={r.name} style={styles.row}>
            <View style={styles.rowTop}>
              <Text style={styles.rowTitle} numberOfLines={2}>{r.title}</Text>
              <Text style={[styles.pill, own.pill, {backgroundColor: back, color}]}>{word(r, 'state')}</Text>
            </View>
            <Text style={styles.small}>{[word(r, 'form_title'), period(r), r.days ? t('df.days', {n: r.days}) : '', r.name].filter(Boolean).join(' · ')}</Text>
            {r.actions?.map(a => (
              <Pressable
                key={a.id}
                onPress={() => {
                  if (!a.ask) return run(r, a);
                  setAnswer('');
                  setAsking({name: r.name, action: a});
                }}
                hitSlop={8}
                style={own.start}
                accessibilityRole="button">
                <Text style={styles.link}>{word(a, 'label')}</Text>
              </Pressable>
            ))}
            {asking?.name === r.name ? (
              <>
                <Text style={styles.label}>{word(asking.action, 'ask')}</Text>
                <TextInput style={[styles.box, styles.multi, fieldAlign(answer)]} value={answer} onChangeText={setAnswer} maxLength={1000} multiline accessibilityLabel={word(asking.action, 'ask')} />
                <Pressable onPress={() => answer.trim().length >= 3 && run(r, asking.action, answer.trim())} style={[styles.main, answer.trim().length < 3 && styles.dim]} accessibilityRole="button">
                  <Text style={styles.mainText}>{t('send')}</Text>
                </Pressable>
              </>
            ) : null}
            {r.can_withdraw ? (
              <Pressable onPress={() => withdraw(r)} hitSlop={8} style={own.start} accessibilityRole="button">
                <Text style={styles.link}>{t('df.withdraw')}</Text>
              </Pressable>
            ) : null}
          </View>
        );
      })}
      {rows && !rows.length ? <Text style={styles.empty}>{t('soa.none')}</Text> : null}
    </Sheet>
  );
}

const own = StyleSheet.create({
  center: {justifyContent: 'center'},
  start: {alignSelf: 'flex-start'},
  hint: {color: BRAND.muted},
  top: {marginTop: 14},
  help: {marginTop: 6},
  grow: {flexShrink: 1},
  pill: {maxWidth: '55%'},
  file: {flexDirection: 'row', alignItems: 'center', gap: 10},
  check: {flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 46, marginTop: 10},
  line: {marginTop: 18, padding: 11, borderRadius: 10, fontSize: 14.5, fontWeight: '600', overflow: 'hidden'},
  ok: {backgroundColor: '#dff5e6', color: '#146c36'},
  bad: {backgroundColor: '#fde7e4', color: '#a32a1c'},
});
