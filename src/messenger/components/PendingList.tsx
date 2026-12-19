import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {useNavigation} from '@react-navigation/native';
import type {StackNavigationProp} from '@react-navigation/stack';
import {BRAND} from '../config';
import {dirStyle, flipIcon, language, t} from '../i18n';
import type {MessengerStack} from '../navigation';
import type {Message} from '../types';
import {docFoldLine, docTitle, waitedText, waitTone, type DocumentApproval} from '../documents';
import {pendingView, ticketLine, usePending, type PendingItem} from '../waiting';

// One card waiting for me: what it is, party and amount, its group, and how long it has waited. Used by
// "Waiting for me" (screens/PendingScreen.tsx) and by Durar Assistant's reminders (ReminderCard below).
// An air ticket shows who flies, the route and the fare; its "group" is the coordinator whose chat it is in.
// done: no longer waiting for me (a reminder's card decided since): dimmed, with a tick instead of its age.
export function PendingRow({item, now, onPress, done}: {item: PendingItem; now: number; onPress: (item: PendingItem) => void; done?: boolean}) {
  const lang = language();
  const waited = now - Date.parse(item.since);
  const tone = waitTone(waited);
  const card = item.card;
  const a = card as unknown as DocumentApproval;
  const ticket = card.kind === 'travel';
  const heading = card.kind === 'travel' ? t('waiting.ticket') : docTitle(a, lang);
  const line = card.kind === 'travel' ? ticketLine(card, n => t('waiting.options', {n})) : docFoldLine(a, lang);
  return (
    <Pressable
      style={({pressed}) => [styles.row, pressed && styles.pressed, done && styles.done]}
      onPress={() => onPress(item)}
      accessibilityRole="button"
      accessibilityLabel={`${heading} ${card.name}, ${waitedText(waited, lang)}`}>
      <Ionicons name={ticket ? 'airplane' : a.vehicle ? 'car' : 'document-text'} size={18} color={BRAND.accent} />
      <View style={styles.middle}>
        <Text style={styles.title} numberOfLines={1}>
          {heading} <Text style={styles.number}>{card.name}</Text>
        </Text>
        {line ? (
          <Text style={styles.line} numberOfLines={1}>
            {line}
          </Text>
        ) : null}
        {item.group ? (
          <Text style={styles.group} numberOfLines={1}>
            {item.group}
          </Text>
        ) : null}
      </View>
      {done ? (
        <Ionicons name="checkmark-done" size={16} color="#067647" />
      ) : (
        <Text style={[styles.age, tone === 'late' && styles.late, tone === 'old' && styles.old]}>{waitedText(waited, lang)}</Text>
      )}
      <Ionicons name={flipIcon('chevron-forward')} size={16} color={BRAND.muted} />
    </Pressable>
  );
}

// Durar Assistant's reminder (the panel's approval-reminders): the cards still waiting for me, each a tap
// away from its chat. Only the reminder's own list; "See everything" opens Waiting for me.
export const reminderItems = (approval: unknown) => pendingView({items: (approval as {items?: unknown} | null)?.items})?.items || [];
export function ReminderCard({m}: {m: Message}) {
  const navigation = useNavigation<StackNavigationProp<MessengerStack>>();
  const pending = usePending();
  const items = reminderItems(m.approval);
  const now = Date.now();
  // Decided since the reminder: no longer in Waiting for me (once that list has loaded).
  const waitingNow = pending.loadedAt ? new Set(pending.items.map(x => x.messageId)) : null;
  return (
    <View style={[styles.card, dirStyle()]}>
      <View style={styles.head}>
        <Ionicons name="alarm-outline" size={16} color={BRAND.accent} />
        <Text style={styles.heading}>{t('waiting.reminder')}</Text>
        <Text style={styles.count}>{items.length}</Text>
      </View>
      {items.map(item => (
        <PendingRow
          key={item.messageId}
          item={item}
          now={now}
          done={!!waitingNow && !waitingNow.has(item.messageId)}
          onPress={x => navigation.push('Chat', {id: x.conversationId, focus: x.messageId})}
        />
      ))}
      <Pressable style={styles.all} onPress={() => navigation.push('Pending')} accessibilityRole="button">
        <Text style={styles.allText}>{t('waiting.see.all')}</Text>
      </Pressable>
    </View>
  );
}
export const isReminder = (approval: unknown) =>
  !!approval && typeof approval === 'object' && (approval as {kind?: unknown}).kind === 'pending-reminder';

const styles = StyleSheet.create({
  row: {flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 12},
  pressed: {backgroundColor: BRAND.bg},
  done: {opacity: 0.55},
  middle: {flex: 1},
  title: {color: BRAND.text, fontWeight: '600', fontSize: 14},
  number: {color: BRAND.sub, fontWeight: '400'},
  line: {color: BRAND.sub, fontSize: 12.5, marginTop: 1},
  group: {color: BRAND.muted, fontSize: 11.5, marginTop: 1},
  age: {fontSize: 12, fontWeight: '700', color: BRAND.sub},
  late: {color: '#b45309'},
  old: {color: BRAND.danger},
  card: {
    backgroundColor: BRAND.card,
    borderColor: BRAND.accent,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 6,
    marginVertical: 4,
    marginHorizontal: 10,
    alignSelf: 'center',
    width: '90%',
    overflow: 'hidden',
  },
  head: {flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 4},
  heading: {flex: 1, fontWeight: '700', color: BRAND.text, fontSize: 15},
  count: {fontSize: 11, fontWeight: '700', color: '#fff', backgroundColor: BRAND.accent, borderRadius: 9, paddingHorizontal: 6, paddingVertical: 1, overflow: 'hidden'},
  all: {paddingHorizontal: 12, paddingVertical: 10, borderTopWidth: 1, borderTopColor: BRAND.line},
  allText: {color: BRAND.accent, fontWeight: '600', fontSize: 13},
});
