import React from 'react';
import {ActivityIndicator, Pressable, StyleSheet, Text} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {useNavigation} from '@react-navigation/native';
import type {StackNavigationProp} from '@react-navigation/stack';
import {BRAND} from '../config';
import {clock, personOf} from '../format';
import type {MessengerStack} from '../navigation';
import {useMaybeMessenger} from '../store';
import {t} from '../i18n';
import {close, cycleRate, pause, resume, setEarpiece, useVoiceBar} from '../voice';

// The voice note playing while its bubble is out of sight: scrolled away in its chat, or
// another screen of Messenger is open. Tapping it goes back to the note.
export function NowPlaying({
  chatId,
  onJump,
}: {
  // The open chat, if any; onJump shows one of its messages.
  chatId?: string;
  onJump?: (messageId: string) => void;
}) {
  const now = useVoiceBar(chatId);
  const messenger = useMaybeMessenger();
  const navigation = useNavigation<StackNavigationProp<MessengerStack>>();
  if (!now || !messenger) return null;
  const who =
    now.sender === messenger.me
      ? t('you')
      : personOf(messenger.people, now.sender).name;
  function open() {
    if (!now) return;
    if (now.conversationId === chatId && onJump) onJump(now.id);
    else if (chatId) navigation.push('Chat', {id: now.conversationId, focus: now.id});
    else navigation.navigate('Chat', {id: now.conversationId, focus: now.id});
  }
  return (
    <Pressable style={styles.bar} onPress={open} accessibilityLabel={t('voice.playing')}>
      <Pressable
        onPress={() => (now.playing ? pause() : resume())}
        hitSlop={8}
        accessibilityLabel={now.playing ? t('pause') : t('play')}>
        {now.loading ? (
          <ActivityIndicator size="small" color={BRAND.accent} />
        ) : (
          <Ionicons name={now.playing ? 'pause' : 'play'} size={22} color={BRAND.accent} />
        )}
      </Pressable>
      <Ionicons name="mic" size={15} color={BRAND.sub} />
      <Text style={styles.who} numberOfLines={1}>
        {who}
      </Text>
      <Text style={styles.time}>
        {clock(now.position)}
        {now.duration ? ` / ${clock(now.duration)}` : ''}
      </Text>
      <Pressable onPress={cycleRate} hitSlop={8} style={styles.rate} accessibilityLabel={t('playback.speed')}>
        <Text style={styles.rateText}>{now.rate}×</Text>
      </Pressable>
      <Pressable
        onPress={() => setEarpiece(!now.earpiece)}
        hitSlop={8}
        accessibilityLabel={now.earpiece ? t('play.speaker') : t('play.earpiece')}>
        <Ionicons
          name={now.earpiece ? 'ear' : 'volume-high'}
          size={18}
          color={now.earpiece ? BRAND.accent : BRAND.sub}
        />
      </Pressable>
      <Pressable onPress={() => close()} hitSlop={8} accessibilityLabel={t('stop')}>
        <Ionicons name="close" size={20} color={BRAND.sub} />
      </Pressable>
    </Pressable>
  );
}
const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: BRAND.accentSoft,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: BRAND.line,
  },
  who: {flex: 1, color: BRAND.text, fontSize: 14, fontWeight: '600'},
  time: {color: BRAND.sub, fontSize: 12, fontVariant: ['tabular-nums']},
  rate: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 10,
    backgroundColor: '#fff',
  },
  rateText: {fontSize: 11.5, fontWeight: '600', color: BRAND.sub},
});
