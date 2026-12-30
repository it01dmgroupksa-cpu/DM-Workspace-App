import React, {useCallback, useEffect, useRef, useState} from 'react';
import {ActivityIndicator, Alert, Image, KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {dirStyle, fieldAlign, t, type StringKey} from '../i18n';
import {logError} from '../errorLog';
import {
  findPeople,
  getTicket,
  listTickets,
  newTicketId,
  sendTicket,
  ticketStep,
  type ItTickets,
  type Ticket,
  type TicketAction,
  type TicketList,
  type TicketPerson,
  type TicketRow,
} from '../itTickets';

// The IT support bot's screens: New ticket, My tickets and one ticket. What ERP adds later (a new category or step)
// shows under its own name.
const NAMES: Record<string, StringKey> = {
  Hardware: 'tk.cat.hardware', Software: 'tk.cat.software', Network: 'tk.cat.network', Email: 'tk.cat.email',
  'ERP-DMS': 'tk.cat.erp', Access: 'tk.cat.access', Printer: 'tk.cat.printer', Other: 'tk.cat.other',
  Low: 'tk.pri.low', Medium: 'tk.pri.medium', High: 'tk.pri.high', Critical: 'tk.pri.critical',
  Open: 'tk.state.open', Assigned: 'tk.state.assigned', 'In Progress': 'tk.state.progress', Waiting: 'tk.state.waiting',
  Solved: 'tk.state.solved', Cancelled: 'tk.state.cancelled',
  opened: 'tk.step.opened', assigned: 'tk.step.assigned', started: 'tk.step.started', waiting: 'tk.step.waiting',
  solved: 'tk.step.solved', reply: 'tk.step.reply', reopened: 'tk.step.reopened', cancelled: 'tk.step.cancelled',
};
export const say = (key: string, params?: Record<string, string>) => (NAMES[key] ? t(NAMES[key], params) : key);
const PILL: Record<string, [string, string]> = {
  Open: ['#e8eefc', '#163da4'], Assigned: ['#e8eefc', '#163da4'], 'In Progress': ['#fff1d6', '#8a5300'],
  Waiting: ['#fde7e4', '#a32a1c'], Solved: ['#dff5e6', '#146c36'], Cancelled: ['#e9ecef', '#4a5560'],
};
export function Pill({state}: {state: string}) {
  const [back, text] = PILL[state] || PILL.Cancelled;
  return <Text style={[styles.pill, {backgroundColor: back, color: text}]}>{say(state)}</Text>;
}

// Also the Statements bot's sheets (StatementSheets).
export function Sheet({title, onClose, onBack, children, foot}: {title: string; onClose: () => void; onBack?: () => void; children: React.ReactNode; foot?: React.ReactNode}) {
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onBack || onClose}>
      <KeyboardAvoidingView style={[styles.backdrop, dirStyle()]} behavior="padding">
        <View style={styles.card}>
          <View style={styles.head}>
            {onBack ? (
              <Pressable onPress={onBack} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('tk.all')}>
                <Ionicons name="arrow-back" size={24} color={BRAND.sub} />
              </Pressable>
            ) : null}
            <Text style={styles.title} numberOfLines={1}>{title}</Text>
            <Pressable onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('close')}>
              <Ionicons name="close" size={24} color={BRAND.sub} />
            </Pressable>
          </View>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">{children}</ScrollView>
          {foot ? <View style={styles.foot}>{foot}</View> : null}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function Chips({label, options, value, onPick}: {label: string; options: string[]; value: string; onPick: (x: string) => void}) {
  return (
    <>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.chips}>
        {options.map(x => (
          <Pressable
            key={x}
            style={[styles.chip, value === x && styles.chipOn]}
            onPress={() => onPick(x)}
            accessibilityRole="radio"
            accessibilityState={{checked: value === x}}>
            <Text style={[styles.chipText, value === x && styles.on]}>{say(x)}</Text>
          </Pressable>
        ))}
      </View>
    </>
  );
}

// New ticket. One client id per opening, so a retry after a dropped connection never makes a second one.
export function NewTicketSheet({config, onClose}: {config: ItTickets; onClose: () => void}) {
  const [clientId] = useState(newTicketId);
  const [subject, setSubject] = useState('');
  const [category, setCategory] = useState('');
  const [priority, setPriority] = useState(config.priorities.includes('Medium') ? 'Medium' : config.priorities[0]);
  const [details, setDetails] = useState('');
  const [photo, setPhoto] = useState<{uri: string; base64: string; name: string} | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  // The IT manager can open a ticket for someone else; only ERP knows who that is.
  const [manager, setManager] = useState(false);
  const [who, setWho] = useState('');
  const [person, setPerson] = useState<TicketPerson | null>(null);
  const [found, setFound] = useState<TicketPerson[] | null>(null);
  useEffect(() => {
    let live = true;
    listTickets('open').then(r => live && setManager(r.manager), () => {});
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    setFound(null);
    if (person || who.trim().length < 2) return;
    let live = true;
    const timer = setTimeout(() => findPeople(who.trim()).then(r => live && setFound(r), () => {}), 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [who, person]);

  // Something typed is not thrown away by a stray tap.
  function leave() {
    if (busy) return;
    if (!subject.trim() && !details.trim() && !photo) return onClose();
    Alert.alert(t('tk.discard'), t('gr.discard.body'), [
      {text: t('gr.discard.keep'), style: 'cancel'},
      {text: t('gr.discard.yes'), style: 'destructive', onPress: onClose},
    ]);
  }
  async function pick(from: 'camera' | 'library') {
    try {
      const allowed = from === 'camera' ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!allowed.granted) return Alert.alert(t('gr.photo'), t(from === 'camera' ? 'gr.photo.camera' : 'gr.photo.library'));
      const options: ImagePicker.ImagePickerOptions = {mediaTypes: ['images'], quality: 0.5, base64: true, exif: false};
      const result = from === 'camera' ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
      const a = result.canceled ? null : result.assets[0];
      if (a?.base64) setPhoto({uri: a.uri, base64: a.base64, name: `ticket-${Date.now()}.jpg`});
    } catch (e: any) {
      logError('upload', e, {what: 'IT ticket photo'});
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
    if (who.trim() && !person) return setProblem(t('tk.need.person'));
    if (subject.trim().length < 3) return setProblem(t('tk.need.subject'));
    if (!category) return setProblem(t('tk.need.category'));
    setProblem('');
    setBusy(true);
    try {
      const r = await sendTicket({clientId, subject, category, priority, details, photo, employee: person?.employee});
      onClose();
      Alert.alert(t('tk.sent'), t('tk.sent.body', {name: r.name}));
    } catch (e: any) {
      setProblem(e?.message || t('gr.failed'));
      setBusy(false);
    }
  }

  return (
    <Sheet
      title={t('tk.title')}
      onClose={leave}
      foot={
        <>
          {problem ? <Text style={styles.problem}>{problem}</Text> : null}
          <Pressable style={[styles.main, busy && styles.dim]} onPress={send} disabled={busy} accessibilityRole="button">
            {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.mainText}>{t('tk.send')}</Text>}
          </Pressable>
        </>
      }>
      {manager ? (
        <>
          <Text style={styles.label}>{t('tk.for')}</Text>
          <TextInput
            style={[styles.box, fieldAlign(who)]}
            value={who}
            onChangeText={x => {
              setWho(x);
              setPerson(null);
            }}
            placeholder={t('tk.for.eg')}
            placeholderTextColor={BRAND.muted}
            autoCorrect={false}
            accessibilityLabel={t('tk.for')}
          />
          {found && !person ? (
            <View style={styles.people}>
              {found.map(p => (
                <Pressable
                  key={p.employee}
                  style={styles.person}
                  onPress={() => {
                    setPerson(p);
                    setWho(p.name);
                  }}
                  accessibilityRole="button">
                  <Text style={styles.personName}>{p.name}</Text>
                  {p.department ? <Text style={styles.small}>{p.department}</Text> : null}
                </Pressable>
              ))}
              {!found.length ? <Text style={[styles.small, styles.person]}>{t('tk.nobody')}</Text> : null}
            </View>
          ) : null}
        </>
      ) : null}
      <Text style={styles.label}>{t('tk.subject')}</Text>
      <TextInput
        style={[styles.box, fieldAlign(subject)]}
        value={subject}
        onChangeText={setSubject}
        maxLength={140}
        placeholder={t('tk.subject.eg')}
        placeholderTextColor={BRAND.muted}
        accessibilityLabel={t('tk.subject')}
      />
      <Chips label={t('tk.about')} options={config.categories} value={category} onPick={setCategory} />
      <Chips label={t('tk.urgent')} options={config.priorities} value={priority} onPick={setPriority} />
      <Text style={styles.label}>{t('gr.details')}</Text>
      <TextInput
        style={[styles.box, styles.multi, fieldAlign(details)]}
        value={details}
        onChangeText={setDetails}
        maxLength={4000}
        multiline
        placeholder={t('tk.details.eg')}
        placeholderTextColor={BRAND.muted}
        accessibilityLabel={t('gr.details')}
      />
      <View style={styles.photo}>
        <Pressable style={styles.photoPick} onPress={askPhoto} accessibilityRole="button">
          {photo ? <Image source={{uri: photo.uri}} style={styles.thumb} /> : <Ionicons name="camera-outline" size={24} color={BRAND.accent} />}
          <Text style={styles.link}>{photo ? t('gr.photo.change') : t('gr.photo.add')}</Text>
        </Pressable>
        {photo ? (
          <Pressable onPress={() => setPhoto(null)} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('gr.photo.remove')}>
            <Ionicons name="trash-outline" size={20} color={BRAND.muted} />
          </Pressable>
        ) : null}
      </View>
    </Sheet>
  );
}

// My tickets: the list ERP gives this person (the IT manager: all of them), and one ticket opened from it. `first`:
// a ticket to open at once (from its card in the chat).
export function TicketsSheet({me, first, onClose}: {me: string; first?: string; onClose: () => void}) {
  const [scope, setScope] = useState<'open' | 'solved'>('open');
  const [list, setList] = useState<TicketList | null>(null);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [opening, setOpening] = useState(!!first);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  // The same id until the step went through: pressing again after a dropped connection never does it twice.
  const stepId = useRef(newTicketId());
  const asked = useRef(0);
  const load = useCallback(async (which: 'open' | 'solved') => {
    const n = ++asked.current;
    setProblem('');
    try {
      const r = await listTickets(which);
      if (n === asked.current) setList(r);
    } catch (e: any) {
      if (n === asked.current) setProblem(e?.message || String(e));
    }
  }, []);
  useEffect(() => {
    setList(null);
    load(scope);
  }, [scope, load]);
  useEffect(
    () => () => {
      asked.current++;
    },
    [],
  );

  useEffect(() => {
    if (!first) return;
    let live = true;
    getTicket(first)
      .then(x => live && setTicket(x), e => live && setProblem(e?.message || String(e)))
      .finally(() => live && setOpening(false));
    return () => {
      live = false;
    };
  }, [first]);

  function show(x: Ticket | null) {
    stepId.current = newTicketId();
    setTicket(x);
    setProblem('');
  }
  function back() {
    show(null);
    setNote('');
    load(scope);
  }
  async function open(name: string) {
    if (busy) return;
    setBusy(true);
    try {
      show(await getTicket(name));
      setNote('');
    } catch (e: any) {
      setProblem(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  }
  async function step(action: TicketAction, user?: string) {
    if (busy || !ticket) return;
    const text = action === 'assign' ? '' : note.trim();
    if (text.length < 2 && (action === 'wait' || action === 'reply')) return setProblem(t(action === 'wait' ? 'tk.need.question' : 'tk.need.message'));
    setBusy(true);
    setProblem('');
    try {
      const r = await ticketStep(ticket.name, action, stepId.current, user ? {user} : {note: text});
      if (action !== 'assign') setNote('');
      if (r) show(r);
      else back();
    } catch (e: any) {
      setProblem(e?.message || t('gr.failed'));
    } finally {
      setBusy(false);
    }
  }

  if (ticket) {
    const can = (a: TicketAction) => ticket.can.includes(a);
    const act = (a: TicketAction, label: StringKey, main = false) =>
      can(a) ? (
        <Pressable style={[styles.act, main && styles.actMain, busy && styles.dim]} onPress={() => step(a)} disabled={busy} accessibilityRole="button">
          <Text style={[styles.actText, main && styles.mainText]}>{t(label)}</Text>
        </Pressable>
      ) : null;
    const fact = (label: StringKey, value?: string) =>
      value ? (
        <View style={styles.fact}>
          <Text style={styles.small}>{t(label)}</Text>
          <Text style={styles.value}>{value}</Text>
        </View>
      ) : null;
    return (
      <Sheet
        title={ticket.name}
        onClose={onClose}
        onBack={back}
        foot={
          can('reply') || can('reopen') || problem ? (
            <>
              {problem ? <Text style={styles.problem}>{problem}</Text> : null}
              <TextInput
                style={[styles.box, styles.note, fieldAlign(note)]}
                value={note}
                onChangeText={setNote}
                maxLength={2000}
                multiline
                placeholder={t(can('reopen') ? 'tk.note.reopen' : 'tk.note')}
                placeholderTextColor={BRAND.muted}
                accessibilityLabel={t(can('reopen') ? 'tk.note.reopen' : 'tk.note')}
              />
              <View style={styles.acts}>
                {act('reply', 'tk.do.reply')}
                {act('start', 'tk.do.start')}
                {act('wait', 'tk.do.wait')}
                {act('solve', 'tk.do.solve', true)}
                {act('reopen', 'tk.do.reopen', true)}
                {act('cancel', 'tk.do.cancel')}
              </View>
            </>
          ) : null
        }>
        <View style={styles.subject}>
          <Text style={styles.subjectText}>{ticket.subject}</Text>
          <Pill state={ticket.state} />
        </View>
        {ticket.details && ticket.details !== ticket.subject ? <Text style={styles.text}>{ticket.details}</Text> : null}
        {ticket.photo ? <Text style={styles.small}>{t('tk.photo.sent')}</Text> : null}
        <View style={styles.facts}>
          {fact('tk.from', ticket.requester)}
          {fact('tk.openedby', ticket.openedBy)}
          {fact('tk.with', ticket.assignee?.name || t('tk.nobody.yet'))}
          {fact('tk.about', say(ticket.category))}
          {fact('tk.urgency', say(ticket.priority))}
        </View>
        {can('assign') && list ? (
          <>
            <Text style={styles.label}>{t(ticket.assignee ? 'tk.move' : 'tk.give')}</Text>
            <View style={styles.chips}>
              {list.technicians
                .filter(p => p.user !== ticket.assignee?.user)
                .map(p => (
                  <Pressable key={p.user} style={[styles.chip, styles.chipOn, busy && styles.dim]} onPress={() => step('assign', p.user)} disabled={busy} accessibilityRole="button">
                    <Text style={[styles.chipText, styles.on]}>{p.user === me ? t('tk.me') : p.name}</Text>
                  </Pressable>
                ))}
            </View>
          </>
        ) : null}
        <Text style={styles.label}>{t('tk.history')}</Text>
        {ticket.log.map(e => (
          <View key={e.n} style={styles.step}>
            <Text style={styles.text}>
              <Text style={styles.bold}>{e.by}</Text> {say(e.kind, {who: e.who})}
            </Text>
            <Text style={styles.small}>{e.at}</Text>
            {e.text ? <Text style={styles.said}>{e.text}</Text> : null}
          </View>
        ))}
      </Sheet>
    );
  }

  if (opening)
    return (
      <Sheet title={first || ''} onClose={onClose}>
        <ActivityIndicator style={styles.loading} color={BRAND.accent} />
      </Sheet>
    );

  const row = (x: TicketRow) => (
    <Pressable key={x.name} style={styles.row} onPress={() => open(x.name)} accessibilityRole="button">
      <View style={styles.rowTop}>
        <Text style={styles.rowTitle} numberOfLines={2}>{x.subject}</Text>
        <Pill state={x.state} />
      </View>
      <Text style={styles.small}>
        {[x.name, x.mine && !list?.manager ? '' : x.requester, x.assignee ? t('tk.at', {who: x.assignee.name}) : t('tk.unassigned'), x.updated].filter(Boolean).join(' · ')}
      </Text>
    </Pressable>
  );
  // The IT manager's own order: what still needs someone comes first.
  const split = !!list?.manager && scope === 'open';
  const free = split ? list.tickets.filter(x => !x.assignee) : [];
  const taken = split ? list.tickets.filter(x => x.assignee) : [];
  return (
    <Sheet title={t(list?.manager ? 'tk.list.all' : 'tk.list')} onClose={onClose}>
      <View style={[styles.chips, styles.tabs]}>
        {(['open', 'solved'] as const).map(x => (
          <Pressable key={x} style={[styles.chip, scope === x && styles.chipOn]} onPress={() => setScope(x)} accessibilityRole="tab" accessibilityState={{selected: scope === x}}>
            <Text style={[styles.chipText, scope === x && styles.on]}>{t(x === 'open' ? 'tk.tab.open' : 'tk.tab.solved')}</Text>
          </Pressable>
        ))}
      </View>
      {problem ? <Text style={styles.problem}>{problem}</Text> : null}
      {!list && !problem ? <ActivityIndicator style={styles.loading} color={BRAND.accent} /> : null}
      {split ? (
        <>
          {free.length ? <Text style={styles.label}>{t('tk.group.free', {n: free.length})}</Text> : null}
          {free.map(row)}
          {taken.length ? <Text style={styles.label}>{t('tk.group.taken', {n: taken.length})}</Text> : null}
          {taken.map(row)}
        </>
      ) : (
        list?.tickets.map(row)
      )}
      {list && !list.tickets.length ? <Text style={styles.empty}>{t(scope === 'open' ? 'tk.none.open' : 'tk.none.solved')}</Text> : null}
    </Sheet>
  );
}

export const styles = StyleSheet.create({
  backdrop: {flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end', paddingTop: 48},
  card: {backgroundColor: '#fff', borderTopLeftRadius: 18, borderTopRightRadius: 18, flexShrink: 1, minHeight: '60%'},
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: BRAND.line,
  },
  title: {flex: 1, fontSize: 18, fontWeight: '700', color: BRAND.text},
  scroll: {flexGrow: 1, flexShrink: 1},
  body: {paddingHorizontal: 18, paddingBottom: 20},
  foot: {gap: 10, paddingHorizontal: 18, paddingTop: 12, paddingBottom: 24, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: BRAND.line},
  label: {fontSize: 13.5, fontWeight: '600', color: BRAND.sub, marginTop: 16, marginBottom: 6},
  small: {fontSize: 12.5, color: BRAND.sub},
  text: {fontSize: 15, lineHeight: 21, color: BRAND.text},
  value: {fontSize: 15, color: BRAND.text},
  bold: {fontWeight: '700'},
  on: {color: BRAND.accent, fontWeight: '700'},
  link: {fontSize: 15, fontWeight: '600', color: BRAND.accent},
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
  multi: {minHeight: 90, textAlignVertical: 'top'},
  note: {maxHeight: 110, textAlignVertical: 'top'},
  chips: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  tabs: {marginTop: 14, marginBottom: 4},
  chip: {borderWidth: 1, borderColor: '#d5dbe1', borderRadius: 20, paddingHorizontal: 14, minHeight: 40, justifyContent: 'center', backgroundColor: '#fff'},
  chipOn: {borderColor: BRAND.accent, backgroundColor: BRAND.accentSoft},
  chipText: {fontSize: 14, color: BRAND.text},
  people: {borderWidth: 1, borderColor: BRAND.line, borderRadius: 10, marginTop: 6},
  person: {paddingHorizontal: 12, paddingVertical: 9},
  personName: {fontSize: 15.5, color: BRAND.text},
  photo: {flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 16},
  photoPick: {flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48},
  thumb: {width: 52, height: 52, borderRadius: 8},
  problem: {color: BRAND.danger, fontSize: 14, marginTop: 4},
  main: {backgroundColor: BRAND.accent, borderRadius: 12, minHeight: 50, alignItems: 'center', justifyContent: 'center'},
  mainText: {fontSize: 16, fontWeight: '700', color: '#fff'},
  dim: {opacity: 0.55},
  pill: {fontSize: 12.5, fontWeight: '700', paddingHorizontal: 9, paddingVertical: 3, borderRadius: 11, overflow: 'hidden'},
  row: {gap: 4, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: BRAND.line},
  rowTop: {flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10},
  rowTitle: {flex: 1, fontSize: 16, fontWeight: '600', color: BRAND.text},
  loading: {marginTop: 40},
  empty: {textAlign: 'center', color: BRAND.muted, marginTop: 40},
  subject: {flexDirection: 'row', alignItems: 'flex-start', gap: 10, marginTop: 16, marginBottom: 6},
  subjectText: {flex: 1, fontSize: 18, fontWeight: '700', color: BRAND.text},
  facts: {flexDirection: 'row', flexWrap: 'wrap', rowGap: 10, marginTop: 12, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: BRAND.line},
  fact: {width: '50%', paddingEnd: 8},
  step: {gap: 2, marginBottom: 12},
  said: {fontSize: 15, color: BRAND.text, backgroundColor: BRAND.bg, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, marginTop: 4, overflow: 'hidden'},
  acts: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  act: {flexGrow: 1, minHeight: 44, paddingHorizontal: 14, borderRadius: 12, borderWidth: 1, borderColor: '#d5dbe1', alignItems: 'center', justifyContent: 'center'},
  actMain: {backgroundColor: BRAND.accent, borderColor: BRAND.accent},
  actText: {fontSize: 14.5, fontWeight: '700', color: BRAND.text},
});
