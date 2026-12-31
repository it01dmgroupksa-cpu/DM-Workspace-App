import React, {useState} from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {POLL_LIMITS, type Message, type Person} from '../types';
import {dirStyle, fieldAlign, mirror, t} from '../i18n';
import {useScreenInsets} from '../screenInsets';
import {PollVotesSheet} from './PollVotesSheet';

// Polls, as in WhatsApp: the card inside a chat bubble, and the form that creates one.
// The panel keeps the poll and its votes (lib/messenger/store.ts); every member's phone
// gets the new counts the moment anyone votes, like a reaction.

// Who chose each option, in the poll's order.
export function tally(m: Message) {
  const votes = m.poll?.votes || [];
  const voters = new Set(votes.map(v => v.user));
  return {
    voters: voters.size,
    options: (m.poll?.options || []).map(o => ({
      ...o,
      users: votes.filter(v => v.option === o.id).map(v => v.user),
    })),
  };
}

// The options I chose after tapping one: a single-answer poll swaps to it (tapping my
// answer again takes it back); a multiple-answer poll toggles it.
export function nextChoice(
  mine: number[],
  option: number,
  multiple: boolean,
): number[] {
  if (mine.includes(option)) return mine.filter(o => o !== option);
  return multiple ? [...mine, option].sort((a, b) => a - b) : [option];
}

export function PollCard({
  m,
  me,
  people,
  canVote,
  onVote,
}: {
  m: Message;
  me: string;
  people: Map<string, Person>;
  canVote: boolean;
  onVote: (m: Message, options: number[]) => void;
}) {
  const poll = m.poll!;
  const {voters, options} = tally(m);
  const mine = poll.votes.filter(v => v.user === me).map(v => v.option);
  const most = Math.max(1, ...options.map(o => o.users.length));
  const sending = !!m.pending || !!m.failed || m.id.startsWith('local-');
  const [votesOpen, setVotesOpen] = useState(false);
  const showVotes = () => setVotesOpen(true);
  return (
    <View style={styles.card}>
      <Text style={styles.question}>{m.body}</Text>
      <View style={styles.kindRow}>
        <Ionicons
          name={poll.multiple ? 'checkbox-outline' : 'radio-button-on-outline'}
          size={13}
          color={BRAND.muted}
        />
        <Text style={styles.kind}>
          {poll.anonymous ? `${t('poll.anonymous')} · ` : ''}
          {poll.multiple ? t('poll.select.many') : t('poll.select.one')}
        </Text>
      </View>
      {options.map(o => {
        const chosen = mine.includes(o.id);
        const share = o.users.length / most;
        return (
          <Pressable
            key={o.id}
            disabled={!canVote || sending}
            onPress={() => onVote(m, nextChoice(mine, o.id, poll.multiple))}
            style={styles.option}
            accessibilityRole={poll.multiple ? 'checkbox' : 'radio'}
            accessibilityState={{checked: chosen, disabled: !canVote || sending}}
            accessibilityLabel={t('poll.option.votes', {text: o.text, n: o.users.length})}>
            <Ionicons
              name={
                poll.multiple
                  ? chosen
                    ? 'checkbox'
                    : 'square-outline'
                  : chosen
                  ? 'radio-button-on'
                  : 'radio-button-off'
              }
              size={22}
              color={chosen ? BRAND.accent : BRAND.muted}
            />
            <View style={styles.grow}>
              <View style={styles.optionTop}>
                <Text style={styles.optionText}>{o.text}</Text>
                <Text style={styles.count}>{o.users.length}</Text>
              </View>
              <View style={styles.track}>
                <View
                  style={[
                    styles.fill,
                    {width: `${Math.round(share * 100)}%`},
                  ]}
                />
              </View>
            </View>
          </Pressable>
        );
      })}
      <Pressable
        onPress={showVotes}
        disabled={sending}
        style={styles.viewVotes}
        accessibilityRole="button">
        <Text style={styles.viewVotesText}>
          {sending
            ? t('poll.sending')
            : voters
            ? t('poll.view.votes', {n: voters})
            : t('poll.no.votes')}
        </Text>
      </Pressable>
      <PollVotesSheet
        message={votesOpen ? m : null}
        me={me}
        people={people}
        onClose={() => setVotesOpen(false)}
      />
    </View>
  );
}

// What is wrong with a poll before it is sent (the panel's rules), or null.
export function pollProblem(question: string, options: string[]) {
  const q = question.trim();
  const filled = options.map(o => o.trim()).filter(Boolean);
  if (!q) return t('poll.need.question');
  if (q.length > POLL_LIMITS.question) return t('poll.question.long');
  if (filled.length < POLL_LIMITS.minOptions)
    return t('poll.need.options');
  if (filled.some(o => o.length > POLL_LIMITS.option))
    return t('poll.option.long');
  const seen = new Set(filled.map(o => o.toLowerCase()));
  if (seen.size !== filled.length) return t('poll.options.same');
  return null;
}

export function PollComposer({
  visible,
  onClose,
  onCreate,
}: {
  visible: boolean;
  onClose: () => void;
  onCreate: (poll: {question: string; options: string[]; multiple: boolean}) => void;
}) {
  const insets = useScreenInsets();
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [multiple, setMultiple] = useState(false);
  function reset() {
    setQuestion('');
    setOptions(['', '']);
    setMultiple(false);
  }
  function setOption(i: number, value: string) {
    const next = options.map((o, j) => (j === i ? value : o));
    // Like WhatsApp: typing in the last box adds an empty one below, up to the limit.
    if (
      i === next.length - 1 &&
      value.trim() &&
      next.length < POLL_LIMITS.maxOptions
    )
      next.push('');
    setOptions(next);
  }
  function removeOption(i: number) {
    const next = options.filter((_, j) => j !== i);
    while (next.length < 2) next.push('');
    setOptions(next);
  }
  const problem = pollProblem(question, options);
  function create() {
    if (problem) return Alert.alert(t('poll'), problem);
    onCreate({
      question: question.trim(),
      options: options.map(o => o.trim()).filter(Boolean),
      multiple,
    });
    reset();
  }
  return (
    <Modal
      visible={visible}
      animationType="slide"
      onRequestClose={onClose}
      presentationStyle="pageSheet">
      <KeyboardAvoidingView
        style={[styles.screen, dirStyle()]}
        // Android runs edge to edge: the keyboard covers this window instead of shrinking it.
        behavior="padding">
        <View style={[styles.header, Platform.OS === 'android' && {paddingTop: insets.top + 12}]}>
          <Pressable onPress={onClose} accessibilityLabel={t('close')} hitSlop={10}>
            <Ionicons name="close" size={26} color={BRAND.sub} />
          </Pressable>
          <Text style={styles.title}>{t('poll.create')}</Text>
          <View style={{width: 26}} />
        </View>
        <ScrollView
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled">
          <Text style={styles.label}>{t('poll.question')}</Text>
          <TextInput
            style={[styles.input, fieldAlign(question)]}
            value={question}
            onChangeText={setQuestion}
            placeholder={t('poll.ask')}
            placeholderTextColor={BRAND.muted}
            maxLength={POLL_LIMITS.question}
            multiline
            autoFocus
          />
          <Text style={styles.label}>{t('poll.options')}</Text>
          {options.map((o, i) => (
            <View key={i} style={styles.optionInputRow}>
              <TextInput
                style={[styles.input, styles.grow, fieldAlign(o)]}
                value={o}
                onChangeText={v => setOption(i, v)}
                placeholder={t('poll.option.n', {n: i + 1})}
                placeholderTextColor={BRAND.muted}
                maxLength={POLL_LIMITS.option}
              />
              {options.length > 2 ? (
                <Pressable
                  onPress={() => removeOption(i)}
                  hitSlop={8}
                  accessibilityLabel={t('poll.remove.option', {n: i + 1})}>
                  <Ionicons name="close-circle" size={22} color={BRAND.muted} />
                </Pressable>
              ) : null}
            </View>
          ))}
          <View style={styles.switchRow}>
            <Text style={styles.switchText}>{t('poll.allow.multiple')}</Text>
            <Switch value={multiple} onValueChange={setMultiple} />
          </View>
        </ScrollView>
        <Pressable
          style={[styles.send, problem ? styles.sendOff : null]}
          onPress={create}
          accessibilityLabel={t('poll.send')}>
          <Ionicons name="send" size={20} color="#fff" style={mirror()} />
          <Text style={styles.sendText}>{t('poll.send')}</Text>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  grow: {flex: 1},
  card: {width: 250, paddingTop: 2},
  question: {fontSize: 16, fontWeight: '700', color: BRAND.text, marginBottom: 2},
  kindRow: {flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 6},
  kind: {fontSize: 12, color: BRAND.muted},
  option: {flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6},
  optionTop: {flexDirection: 'row', justifyContent: 'space-between', gap: 8},
  optionText: {flexShrink: 1, fontSize: 15, color: BRAND.text},
  count: {fontSize: 13, color: BRAND.sub, fontVariant: ['tabular-nums']},
  track: {
    height: 5,
    borderRadius: 3,
    backgroundColor: 'rgba(0,0,0,0.08)',
    marginTop: 5,
    overflow: 'hidden',
  },
  fill: {height: 5, borderRadius: 3, backgroundColor: BRAND.accent},
  viewVotes: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: BRAND.line,
    marginTop: 6,
    paddingTop: 8,
    paddingBottom: 2,
    alignItems: 'center',
  },
  viewVotesText: {color: BRAND.accent, fontWeight: '600', fontSize: 14},
  screen: {flex: 1, backgroundColor: '#fff'},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: Platform.OS === 'ios' ? 16 : 12,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: BRAND.line,
  },
  title: {fontSize: 17, fontWeight: '700', color: BRAND.text},
  body: {padding: 16, gap: 8},
  label: {fontSize: 13, fontWeight: '700', color: BRAND.sub, marginTop: 8},
  input: {
    borderWidth: 1,
    borderColor: BRAND.line,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
    color: BRAND.text,
  },
  optionInputRow: {flexDirection: 'row', alignItems: 'center', gap: 8},
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 12,
  },
  switchText: {fontSize: 15, color: BRAND.text},
  send: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    margin: 16,
    marginBottom: Platform.OS === 'ios' ? 34 : 16,
    paddingVertical: 14,
    borderRadius: 24,
    backgroundColor: BRAND.accent,
  },
  sendOff: {opacity: 0.5},
  sendText: {color: '#fff', fontWeight: '700', fontSize: 16},
});
