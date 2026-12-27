import React, {useEffect, useRef, useState} from 'react';
import {ActivityIndicator, Alert, Platform, Pressable, Text, TextInput, View} from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';
import {BRAND} from '../config';
import {fieldAlign, t, type StringKey} from '../i18n';
import {
  docName,
  findCustomers,
  LEDGER,
  myStatements,
  newStatementId,
  periodText,
  sendStatement,
  statementForm,
  statementsLeft,
  type StatementCustomer,
  type StatementForm,
  type StatementRow,
} from '../statements';
import {Sheet, styles} from './TicketSheets';

// The Statements bot's screens: New statement and My requests.

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dateOf = (s: string) => new Date(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));

// The phone's own date picker: a dialog on Android, its compact button on iPhone.
function DateField({label, value, max, onChange}: {label: string; value: string; max: string; onChange: (x: string) => void}) {
  const [open, setOpen] = useState(false);
  const picker = (
    <DateTimePicker
      value={dateOf(value)}
      maximumDate={dateOf(max)}
      mode="date"
      display={Platform.OS === 'ios' ? 'compact' : 'default'}
      onChange={(event, date) => {
        setOpen(false);
        if (date && event.type !== 'dismissed') onChange(iso(date));
      }}
    />
  );
  return (
    <View style={styles.fact}>
      <Text style={styles.label}>{label}</Text>
      {Platform.OS === 'ios' ? (
        <View style={styles.photo}>{picker}</View>
      ) : (
        <>
          <Pressable style={[styles.box, {justifyContent: 'center'}]} onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel={label}>
            <Text style={styles.value}>{value}</Text>
          </Pressable>
          {open ? picker : null}
        </>
      )}
    </View>
  );
}

// New statement. One client id per opening, so a retry after a dropped connection never makes a second request.
export function NewStatementSheet({onClose}: {onClose: () => void}) {
  const [clientId] = useState(newStatementId);
  const [form, setForm] = useState<StatementForm | null>(null);
  const [query, setQuery] = useState('');
  const [customer, setCustomer] = useState<StatementCustomer | null>(null);
  const [type, setType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    let live = true;
    statementForm().then(
      f => {
        if (!live) return;
        setForm(f);
        setType(f.doc_types[0]);
        setTo(f.today);
        setFrom(`${f.today.slice(0, 4)}-01-01`);
        if (!f.customers.length) setProblem(t('soa.customers.none'));
      },
      e => live && setProblem(e?.message || String(e)),
    );
    return () => {
      live = false;
    };
  }, []);

  const left = form ? statementsLeft(form, type) : null;
  async function send() {
    if (busy || !form || left === 0) return;
    if (!customer) return setProblem(t('soa.need.customer'));
    if (type === LEDGER && from > to) return setProblem(t('soa.need.dates'));
    setProblem('');
    setBusy(true);
    try {
      const r = await sendStatement({clientId, customer: customer.customer, type, from, to, note});
      onClose();
      Alert.alert(t('soa.sent'), t(r.status === 'Failed' ? 'soa.sent.failed' : 'soa.sent.body'));
    } catch (e: any) {
      setProblem(e?.message || t('gr.failed'));
      setBusy(false);
    }
  }
  const found = customer ? [] : findCustomers(form?.customers || [], query).slice(0, 30);

  return (
    <Sheet
      title={t('soa.title')}
      onClose={() => !busy && onClose()}
      foot={
        <>
          {problem ? <Text style={styles.problem}>{problem}</Text> : null}
          {form ? (
            <Pressable style={[styles.main, (busy || left === 0) && styles.dim]} onPress={send} disabled={busy || left === 0} accessibilityRole="button">
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.mainText}>{t('soa.send')}</Text>}
            </Pressable>
          ) : null}
        </>
      }>
      {!form ? (
        problem ? null : (
          <>
            <ActivityIndicator style={styles.loading} color={BRAND.accent} />
            <Text style={styles.empty}>{t('soa.loading')}</Text>
          </>
        )
      ) : (
        <>
          <Text style={styles.label}>{t('soa.customer')}</Text>
          <TextInput
            style={[styles.box, fieldAlign(query)]}
            value={query}
            onChangeText={x => {
              setQuery(x);
              setCustomer(null);
            }}
            placeholder={t('soa.customer.eg')}
            placeholderTextColor={BRAND.muted}
            autoCorrect={false}
            accessibilityLabel={t('soa.customer')}
          />
          {!customer && query.trim() ? (
            <View style={styles.people}>
              {found.map(c => (
                <Pressable
                  key={c.customer}
                  style={styles.person}
                  onPress={() => {
                    setCustomer(c);
                    setQuery(c.customer_name);
                    setProblem('');
                  }}
                  accessibilityRole="button">
                  <Text style={styles.personName}>{c.customer_name}</Text>
                </Pressable>
              ))}
              {!found.length ? <Text style={[styles.small, styles.person]}>{t('soa.customer.none')}</Text> : null}
            </View>
          ) : null}
          <Text style={styles.label}>{t('soa.document')}</Text>
          <View style={styles.chips}>
            {form.doc_types.map(x => (
              <Pressable
                key={x}
                style={[styles.chip, type === x && styles.chipOn]}
                onPress={() => setType(x)}
                accessibilityRole="radio"
                accessibilityState={{checked: type === x}}>
                <Text style={[styles.chipText, type === x && styles.on]}>{docName(x)}</Text>
              </Pressable>
            ))}
          </View>
          <View style={{flexDirection: 'row'}}>
            {type === LEDGER ? <DateField label={t('soa.from')} value={from} max={form.today} onChange={setFrom} /> : null}
            <DateField label={t(type === LEDGER ? 'soa.to' : 'soa.asof')} value={to} max={form.today} onChange={setTo} />
          </View>
          <Text style={styles.label}>{t('soa.note')}</Text>
          <TextInput
            style={[styles.box, styles.note, fieldAlign(note)]}
            value={note}
            onChangeText={setNote}
            maxLength={500}
            multiline
            accessibilityLabel={t('soa.note')}
          />
          {left === null ? null : <Text style={[styles.small, {marginTop: 12}]}>{left ? t('soa.left', {n: left}) : t('soa.left.none')}</Text>}
        </>
      )}
    </Sheet>
  );
}

const PILL: Record<string, [StringKey, string, string]> = {
  Approved: ['soa.state.approved', '#dff5e6', '#146c36'],
  Sent: ['soa.state.approved', '#dff5e6', '#146c36'],
  Rejected: ['soa.state.rejected', '#fde7e4', '#a32a1c'],
  Failed: ['soa.state.failed', '#fde7e4', '#a32a1c'],
};
export function StatementsSheet({onClose}: {onClose: () => void}) {
  const [rows, setRows] = useState<StatementRow[] | null>(null);
  const [problem, setProblem] = useState('');
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    myStatements().then(
      r => live.current && setRows(r),
      e => live.current && setProblem(e?.message || String(e)),
    );
    return () => {
      live.current = false;
    };
  }, []);
  return (
    <Sheet title={t('soa.list')} onClose={onClose}>
      {problem ? <Text style={styles.problem}>{problem}</Text> : null}
      {!rows && !problem ? <ActivityIndicator style={styles.loading} color={BRAND.accent} /> : null}
      {rows?.map(r => {
        const [label, back, color] = PILL[r.status] || (['soa.state.waiting', '#fff1d6', '#8a5300'] as [StringKey, string, string]);
        return (
          <View key={r.name} style={styles.row}>
            <View style={styles.rowTop}>
              <Text style={styles.rowTitle} numberOfLines={2}>{r.customer_name || r.customer}</Text>
              <Text style={[styles.pill, {backgroundColor: back, color}]}>{t(label)}</Text>
            </View>
            <Text style={styles.small}>
              {[docName(r.document_type), periodText(r.document_type, r.from_date, r.to_date), r.creation.slice(0, 16)].join(' · ')}
            </Text>
            {r.status === 'Rejected' && r.review_note ? <Text style={styles.small}>{t('soa.reason', {reason: r.review_note})}</Text> : null}
          </View>
        );
      })}
      {rows && !rows.length ? <Text style={styles.empty}>{t('soa.none')}</Text> : null}
    </Sheet>
  );
}
