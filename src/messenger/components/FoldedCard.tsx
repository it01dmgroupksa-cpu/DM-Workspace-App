import React, {useCallback, useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';

// A decided card (approved, rejected, delivered…) folded to a line in the chat, so cards still waiting
// stand out while scrolling: what it is, its number and state, then party · amount · who · when. A tap
// opens the whole card; its header's fold button closes it again. Which cards are open is kept for as
// long as the app runs (the chat's list recycles its rows).
const opened = new Set<string>();
export function useFold(id: string) {
  const [open, setOpen] = useState(() => opened.has(id));
  const toggle = useCallback(() => {
    setOpen(was => {
      if (was) opened.delete(id);
      else opened.add(id);
      return !was;
    });
  }, [id]);
  return [open, toggle] as const;
}

export type Tone = 'ok' | 'no' | null;
export function FoldedCard({
  icon,
  title,
  number,
  state,
  tone,
  line,
  rtl,
  hint,
  onOpen,
}: {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  title: string;
  number: string;
  state: string;
  tone: Tone;
  line: string;
  rtl?: boolean;
  hint: string;
  onOpen: () => void;
}) {
  const dir = rtl ? styles.rtlText : null;
  return (
    <Pressable
      style={[styles.card, rtl ? styles.rtl : styles.ltr]}
      onPress={onOpen}
      accessibilityRole="button"
      accessibilityLabel={`${title} ${number}, ${state}`}
      accessibilityHint={hint}>
      <View style={styles.head}>
        <Ionicons name={icon} size={14} color={tone === 'no' ? BRAND.danger : tone === 'ok' ? '#067647' : BRAND.muted} />
        <Text style={[styles.title, dir]} numberOfLines={1}>
          {title} <Text style={styles.number}>{number}</Text>
        </Text>
        <Text style={[styles.badge, tone === 'ok' && styles.ok, tone === 'no' && styles.no]} numberOfLines={1}>
          {state}
        </Text>
        <Ionicons name="chevron-down" size={16} color={BRAND.muted} />
      </View>
      {line ? (
        <Text style={[styles.line, dir]} numberOfLines={1}>
          {line}
        </Text>
      ) : null}
    </Pressable>
  );
}

// The open card's fold button (top corner of its header).
export function FoldButton({onPress, label}: {onPress: () => void; label: string}) {
  return (
    <Pressable onPress={onPress} hitSlop={10} accessibilityRole="button" accessibilityLabel={label}>
      <Ionicons name="chevron-up" size={18} color={BRAND.muted} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: BRAND.card,
    borderColor: BRAND.line,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
    marginVertical: 3,
    marginHorizontal: 10,
    alignSelf: 'center',
    width: '90%',
    opacity: 0.92,
  },
  ltr: {direction: 'ltr'},
  rtl: {direction: 'rtl'},
  rtlText: {writingDirection: 'rtl', textAlign: 'right'},
  head: {flexDirection: 'row', alignItems: 'center', gap: 6},
  title: {flex: 1, fontWeight: '600', color: BRAND.text, fontSize: 13},
  number: {fontWeight: '400', color: BRAND.sub},
  badge: {fontSize: 10.5, color: BRAND.sub, backgroundColor: BRAND.bg, borderRadius: 8, paddingHorizontal: 6, paddingVertical: 1, overflow: 'hidden', maxWidth: 140},
  ok: {color: '#067647', backgroundColor: '#dcfae6'},
  no: {color: BRAND.danger, backgroundColor: '#fee4e2'},
  line: {color: BRAND.muted, fontSize: 11.5, marginTop: 2},
});
