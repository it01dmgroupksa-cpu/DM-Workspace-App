import React, {useEffect, useState} from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {BRAND} from '../config';
import {personOf} from '../format';
import {reactionList} from '../emoji';
import type {Message, Person} from '../types';
import {Avatar} from './Avatar';
import {dirStyle, t} from '../i18n';
import {emojify} from './Emoji';

// Who reacted to a message, as on WhatsApp: everyone with their emoji, me first with
// "Tap to remove", and a chip per emoji to see only those when there are several.
export function ReactionsSheet({
  message,
  me,
  people,
  onClose,
  onRemove,
}: {
  message: Message | null;
  me: string;
  people: Map<string, Person>;
  onClose: () => void;
  // Takes my reaction off (reacting again with the same emoji does that).
  onRemove: (m: Message, emoji: string) => void;
}) {
  const [only, setOnly] = useState<string | null>(null);
  useEffect(() => setOnly(null), [message?.id]);
  const {people: rows, emojis} = reactionList(message?.reactions || [], me);
  // A filter for an emoji nobody uses any more shows everyone.
  const filter = only && emojis.some(e => e.emoji === only) ? only : null;
  const shown = filter ? rows.filter(r => r.emoji === filter) : rows;
  return (
    <Modal
      visible={!!message && rows.length > 0}
      transparent
      animationType="fade"
      onRequestClose={onClose}>
      <Pressable style={[styles.backdrop, dirStyle()]} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={() => {}}>
          <Text style={styles.title}>
            {t('reactions.count', {n: rows.length})}
          </Text>
          {emojis.length > 1 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.chipsScroll}
              contentContainerStyle={styles.chips}>
              {[{emoji: null, count: rows.length}, ...emojis].map(chip => (
                <Pressable
                  key={chip.emoji || 'all'}
                  onPress={() => setOnly(chip.emoji)}
                  style={[styles.chip, filter === chip.emoji && styles.chipOn]}>
                  <Text style={styles.chipText}>
                    {chip.emoji ? emojify(`${chip.emoji} ${chip.count}`, 14) : t('reactions.all', {n: chip.count})}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          ) : null}
          <ScrollView bounces={false} style={{maxHeight: 420}}>
            {shown.map(r => {
              const mine = r.user === me;
              return (
                <Pressable
                  key={r.user}
                  disabled={!mine}
                  accessibilityLabel={mine ? t('reaction.remove.mine') : undefined}
                  onPress={() => {
                    onClose();
                    if (message) onRemove(message, r.emoji);
                  }}
                  style={({pressed}) => [
                    styles.row,
                    pressed && {backgroundColor: BRAND.bg},
                  ]}>
                  <Avatar person={personOf(people, r.user)} size={40} />
                  <View style={styles.grow}>
                    <Text numberOfLines={1} style={styles.name}>
                      {mine ? t('you') : personOf(people, r.user).name}
                    </Text>
                    {mine ? <Text style={styles.hint}>{t('reaction.tap.remove')}</Text> : null}
                  </View>
                  <Text style={styles.emoji}>{emojify(r.emoji, 24)}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
          <View style={{height: 24}} />
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.3)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: '#fff',
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingTop: 14,
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
    color: BRAND.text,
    paddingHorizontal: 20,
    paddingBottom: 8,
  },
  chipsScroll: {flexGrow: 0},
  chips: {gap: 8, paddingHorizontal: 16, paddingBottom: 8},
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: BRAND.bg,
  },
  chipOn: {backgroundColor: BRAND.accentSoft},
  chipText: {fontSize: 14, color: BRAND.text},
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 20,
    paddingVertical: 9,
  },
  grow: {flex: 1},
  name: {fontSize: 15.5, fontWeight: '600', color: BRAND.text},
  hint: {fontSize: 12.5, color: BRAND.muted, marginTop: 1},
  emoji: {fontSize: 24},
});
