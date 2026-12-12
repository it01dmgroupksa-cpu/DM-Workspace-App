import React from 'react';
import {Modal, Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {dayLabel, personOf, time} from '../format';
import type {Message, Person} from '../types';
import {Avatar} from './Avatar';
import {dirStyle, t} from '../i18n';

// "View votes", as on WhatsApp: the question, then each option with its count, a bar and
// who chose it (photo, name, when). In an anonymous poll a member who is not a group admin
// sees the counts, their own vote and "Only group admins can see who voted".

export type VoteSection = {
  id: number;
  text: string;
  count: number;
  share: number; // of the most-chosen option, 0–1, for the bar
  voters: {user: string; at?: string}[]; // me first, then newest first
};

export function voteSections(m: Message, me: string): {sections: VoteSection[]; hidden: boolean; people: number} {
  const poll = m.poll;
  const votes = poll?.votes || [];
  const hidden = poll?.seeVoters === false;
  const sections = (poll?.options || []).map(o => {
    const chosen = votes.filter(v => v.option === o.id);
    const voters = chosen
      .filter(v => !hidden || v.user === me)
      .map(v => ({user: v.user, at: v.at}))
      .sort((a, b) => (a.user === me ? -1 : b.user === me ? 1 : (b.at || '').localeCompare(a.at || '')));
    return {id: o.id, text: o.text, count: chosen.length, share: 0, voters};
  });
  const most = Math.max(1, ...sections.map(s => s.count));
  for (const s of sections) s.share = s.count / most;
  return {sections, hidden, people: new Set(votes.map(v => v.user)).size};
}

const when = (at?: string) => (at ? t('poll.voted.at', {day: dayLabel(at), time: time(at)}) : '');

export function PollVotesSheet({
  message,
  me,
  people,
  onClose,
}: {
  message: Message | null;
  me: string;
  people: Map<string, Person>;
  onClose: () => void;
}) {
  const {sections, hidden, people: count} = message ? voteSections(message, me) : {sections: [], hidden: false, people: 0};
  return (
    <Modal visible={!!message} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={[styles.backdrop, dirStyle()]} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={() => {}}>
          <View style={styles.handle} />
          <View style={styles.head}>
            <Ionicons name="stats-chart" size={18} color={BRAND.accent} />
            <Text style={styles.title}>{t('poll.votes')}</Text>
            <Text style={styles.total}>{t('poll.people', {n: count})}</Text>
          </View>
          <Text style={styles.question}>{message?.body}</Text>
          {hidden ? (
            <View style={styles.notice}>
              <Ionicons name="eye-off-outline" size={16} color={BRAND.accent} />
              <Text style={styles.noticeText}>{t('poll.admins.only')}</Text>
            </View>
          ) : null}
          <ScrollView bounces={false} style={styles.list}>
            {sections.map(s => (
              <View key={s.id} style={styles.section}>
                <View style={styles.optionTop}>
                  <Text style={styles.option}>{s.text}</Text>
                  <Text style={styles.count}>{s.count}</Text>
                </View>
                <View style={styles.track}>
                  <View style={[styles.fill, {width: `${Math.round(s.share * 100)}%`}]} />
                </View>
                {s.voters.map(v => {
                  const mine = v.user === me;
                  const person = personOf(people, v.user);
                  return (
                    <View key={v.user} style={styles.row}>
                      <Avatar person={person} size={36} />
                      <View style={styles.grow}>
                        <Text numberOfLines={1} style={styles.name}>
                          {mine ? t('you') : person.name}
                        </Text>
                        {v.at ? <Text style={styles.at}>{when(v.at)}</Text> : null}
                      </View>
                    </View>
                  );
                })}
                {!s.count ? <Text style={styles.none}>{t('poll.option.none')}</Text> : null}
              </View>
            ))}
          </ScrollView>
          <View style={{height: 20}} />
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {flex: 1, backgroundColor: 'rgba(0,0,0,0.3)', justifyContent: 'flex-end'},
  sheet: {backgroundColor: '#fff', borderTopLeftRadius: 18, borderTopRightRadius: 18, paddingTop: 8, maxHeight: '85%'},
  handle: {alignSelf: 'center', width: 36, height: 4, borderRadius: 2, backgroundColor: BRAND.line, marginBottom: 10},
  head: {flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 20},
  title: {flex: 1, fontSize: 16, fontWeight: '700', color: BRAND.text},
  total: {fontSize: 13, color: BRAND.muted},
  question: {fontSize: 15, fontWeight: '600', color: BRAND.text, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 6},
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginTop: 4,
    marginBottom: 4,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: BRAND.accentSoft,
  },
  noticeText: {flex: 1, fontSize: 13, color: BRAND.accent, fontWeight: '600'},
  list: {flexGrow: 0},
  section: {paddingHorizontal: 20, paddingTop: 12, paddingBottom: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: BRAND.line},
  optionTop: {flexDirection: 'row', alignItems: 'center', gap: 10},
  option: {flex: 1, fontSize: 15, fontWeight: '600', color: BRAND.text},
  count: {fontSize: 14, fontWeight: '700', color: BRAND.accent},
  track: {height: 6, borderRadius: 3, backgroundColor: BRAND.bg, marginTop: 6, marginBottom: 6, overflow: 'hidden'},
  fill: {height: 6, borderRadius: 3, backgroundColor: BRAND.accent},
  row: {flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6},
  grow: {flex: 1},
  name: {fontSize: 15, fontWeight: '500', color: BRAND.text},
  at: {fontSize: 12.5, color: BRAND.muted, marginTop: 1},
  none: {fontSize: 13, color: BRAND.muted, paddingVertical: 4},
});
