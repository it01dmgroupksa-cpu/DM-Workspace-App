import React, {useRef, useState} from 'react';
import {ActivityIndicator, Alert, Pressable, StyleSheet, Text, TextInput, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {dirStyle, fieldAlign, language, t} from '../i18n';
import {documentText} from '../documents';
import {logError} from '../errorLog';
import {getTicket, listTickets, newTicketId, ticketStep, type TicketAction, type TicketCardData} from '../itTickets';
import type {Message} from '../types';
import {ChatImage} from './ChatImage';
import {FoldButton, FoldedCard, useFold} from './FoldedCard';
import {Pill, say, Sheet, styles as sheet, TicketsSheet} from './TicketSheets';

// An IT support ticket in the chat with the IT support bot: one card that the panel rewrites with every step. The panel
// says which buttons this person gets; ERP checks each press. A closed ticket folds to a line.
export function TicketCard({m, me, onView}: {m: Message; me: string; onView: (m: Message) => void}) {
  const a = m.approval as unknown as TicketCardData;
  const [open, toggle] = useFold(m.id);
  const closed = a.state === 'Solved' || a.state === 'Cancelled';
  if (!closed || open) return <OpenCard m={m} a={a} me={me} onView={onView} onFold={closed ? toggle : undefined} />;
  return (
    <FoldedCard
      icon="headset-outline"
      title={a.subject}
      number={a.name}
      state={say(a.state)}
      tone={a.state === 'Solved' ? 'ok' : null}
      line={[a.requester, a.assignee, a.last?.at].filter(Boolean).join(' · ')}
      rtl={language() === 'ar'}
      hint={documentText(language()).tapToOpen}
      onOpen={toggle}
    />
  );
}

type Person = {user: string; name: string};
function OpenCard({m, a, me, onView, onFold}: {m: Message; a: TicketCardData; me: string; onView: (m: Message) => void; onFold?: () => void}) {
  const [busy, setBusy] = useState('');
  const [doneAt, setDoneAt] = useState(0); // the step the card showed when a button here went through: they wait for the next
  const [viewing, setViewing] = useState(false);
  const [people, setPeople] = useState<Person[] | null>(null);
  const [solving, setSolving] = useState(false);
  const [note, setNote] = useState('');
  // The same id until it went through: pressing again after a dropped connection never does it twice. The action is
  // part of it, so another button pressed after that is never taken for the first one.
  const stepId = useRef(newTicketId());
  const f = m.file;
  const ratio = f?.width && f?.height ? Math.max(1, Math.min(1.8, f.width / f.height)) : 1.45;

  async function run(what: string, work: () => Promise<void>) {
    if (busy) return;
    setBusy(what);
    try {
      await work();
    } catch (e: any) {
      logError('approval', e, {doctype: a.doctype, name: a.name, action: what});
      Alert.alert(t('tk.card.failed'), e?.message || t('gr.failed'));
    } finally {
      setBusy('');
    }
  }
  const step = (action: TicketAction, extra: {note?: string; user?: string} = {}) =>
    run(action, async () => {
      await ticketStep(a.name, action, `${stepId.current}-${action}${extra.user || ''}`.slice(0, 80), extra);
      stepId.current = newTicketId();
      setDoneAt(a.seq);
      setPeople(null);
      setSolving(false);
      setNote('');
    });
  // ERP says who can do it, and whether someone has the ticket by now.
  const askWho = () =>
    run('who', async () => {
      const [list, ticket] = await Promise.all([listTickets('open'), getTicket(a.name)]);
      if (ticket.assignee) Alert.alert(a.name, t('tk.card.taken', {who: ticket.assignee.name}));
      else setPeople(list.technicians);
    });

  const button = (what: string, label: string, onPress: () => void, main: boolean) => (
    <Pressable key={what} style={[styles.button, !main && styles.plain, busy && styles.dim]} onPress={onPress} disabled={!!busy} accessibilityRole="button" accessibilityLabel={label}>
      {busy === what ? <ActivityIndicator size="small" color={main ? '#fff' : BRAND.accent} /> : <Text style={main ? styles.buttonText : styles.plainText}>{label}</Text>}
    </Pressable>
  );
  const has = (b: string) => a.buttons.includes(b) && (b === 'open' || doneAt !== a.seq);
  const row = (label: string, value: string, look?: object) =>
    value ? (
      <View style={styles.row}>
        <Text style={styles.label}>{label}</Text>
        <Text style={[styles.value, look]}>{value}</Text>
      </View>
    ) : null;
  const last = a.last && a.last.kind !== 'opened' ? a.last : null;
  return (
    <View style={[styles.card, dirStyle()]}>
      <View style={styles.head}>
        <Ionicons name="headset-outline" size={16} color={BRAND.accent} />
        <Text style={styles.title}>{t('tk.card')}</Text>
        <Pill state={a.state} />
        {onFold ? <FoldButton onPress={onFold} label={documentText(language()).fold} /> : null}
      </View>
      <Text style={styles.subject}>{a.subject}</Text>
      <Text style={styles.ref}>{a.name}</Text>
      {f ? (
        <Pressable onPress={() => onView(m)} accessibilityRole="imagebutton" accessibilityLabel={t('tk.card.photo')}>
          <ChatImage m={m} pick={file => file.url} resizeMode="contain" style={[styles.photo, {aspectRatio: ratio}]} />
        </Pressable>
      ) : null}
      {a.details ? <Text style={styles.details} numberOfLines={5}>{a.details}</Text> : null}
      {row(t('tk.from'), a.requester)}
      {row(t('tk.with'), a.assignee || t('tk.nobody.yet'))}
      {row(t('tk.about'), say(a.category))}
      {row(t('tk.urgency'), say(a.priority), a.priority === 'Critical' ? styles.critical : undefined)}
      {last ? (
        <View style={styles.last}>
          <Text style={styles.value0}>
            <Text style={styles.bold}>{last.by}</Text> {say(last.kind, {who: last.who})} <Text style={styles.ref}>{last.at}</Text>
          </Text>
          {last.text ? <Text style={styles.said}>{last.text}</Text> : null}
        </View>
      ) : null}
      {a.buttons.length ? (
        <View style={styles.actions}>
          {has('open') ? button('open', t('tk.card.open'), () => setViewing(true), false) : null}
          {has('assign') ? button('who', t('tk.card.assign'), askWho, true) : null}
          {has('start') ? button('start', t('tk.do.start'), () => step('start'), a.state !== 'Waiting') : null}
          {has('solve') ? button('solve', t('tk.do.solve'), () => setSolving(true), a.state === 'In Progress') : null}
        </View>
      ) : null}

      {viewing ? <TicketsSheet me={me} first={a.name} onClose={() => setViewing(false)} /> : null}
      {people ? (
        <Sheet title={t('tk.card.who')} onClose={() => setPeople(null)}>
          <Text style={sheet.label}>{a.subject}</Text>
          <View style={sheet.chips}>
            {people.map(p => (
              <Pressable key={p.user} style={[sheet.chip, sheet.chipOn, busy && sheet.dim]} onPress={() => step('assign', {user: p.user})} disabled={!!busy} accessibilityRole="button">
                <Text style={[sheet.chipText, sheet.on]}>{p.user === me ? t('tk.me') : p.name}</Text>
              </Pressable>
            ))}
          </View>
        </Sheet>
      ) : null}
      {solving ? (
        <Sheet
          title={t('tk.card.solve')}
          onClose={() => setSolving(false)}
          foot={
            <Pressable
              style={[sheet.main, busy && sheet.dim]}
              onPress={() => step('solve', {note: note.trim()})}
              disabled={!!busy}
              accessibilityRole="button"
              accessibilityLabel={t('tk.card.solve')}>
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={sheet.mainText}>{t('tk.do.solve')}</Text>}
            </Pressable>
          }>
          <Text style={sheet.label}>{t('tk.card.solve.note', {who: a.requester})}</Text>
          <TextInput
            style={[sheet.box, sheet.multi, fieldAlign(note)]}
            value={note}
            onChangeText={setNote}
            multiline
            maxLength={2000}
            accessibilityLabel={t('tk.card.solve.note', {who: a.requester})}
          />
        </Sheet>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {backgroundColor: BRAND.card, borderColor: BRAND.accent, borderWidth: 1, borderRadius: 12, padding: 12, marginVertical: 4, alignSelf: 'center', width: '90%'},
  head: {flexDirection: 'row', alignItems: 'center', gap: 6},
  title: {flex: 1, fontWeight: '700', color: BRAND.text, fontSize: 14},
  subject: {marginTop: 8, fontSize: 16, fontWeight: '600', color: BRAND.text},
  ref: {color: BRAND.muted, fontSize: 12, fontWeight: '400'},
  photo: {width: '100%', borderRadius: 8, marginTop: 8, backgroundColor: BRAND.bg},
  details: {marginTop: 8, fontSize: 14, lineHeight: 20, color: BRAND.text},
  row: {flexDirection: 'row', gap: 8, marginTop: 6},
  label: {color: BRAND.muted, width: 84, fontSize: 13},
  value: {flex: 1, color: BRAND.text, fontSize: 13},
  value0: {color: BRAND.text, fontSize: 13},
  critical: {color: BRAND.danger, fontWeight: '700'},
  bold: {fontWeight: '700'},
  last: {marginTop: 10, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: BRAND.line},
  said: {fontSize: 14, color: BRAND.text, backgroundColor: BRAND.bg, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 7, marginTop: 5, overflow: 'hidden'},
  actions: {flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12},
  button: {backgroundColor: BRAND.accent, borderRadius: 18, paddingHorizontal: 16, minHeight: 40, justifyContent: 'center', borderWidth: 1, borderColor: BRAND.accent},
  buttonText: {color: '#fff', fontWeight: '600'},
  plain: {backgroundColor: 'transparent', borderColor: BRAND.line},
  plainText: {color: BRAND.text, fontWeight: '600'},
  dim: {opacity: 0.55},
});
