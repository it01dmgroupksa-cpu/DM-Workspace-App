import React, {useEffect, useRef, useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {Ionicons, MaterialCommunityIcons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {dirStyle, t} from '../i18n';
import {buttonLabel, filledButton, tapTime} from '../actionButtons';
import type {ActionButton, Conversation} from '../types';

// Group action buttons, floating under the chat's header: every member sees them; a tap is private (no chat
// message) and shows "Checked in at 09:02 · Undo" for 5 seconds under the row. The button I pressed last
// today stays filled with its time. Admins get the logs icon at the end.
export const PRAYER = '#0b6e5f';
const PRAYER_SOFT = '#e6f4f1';
const WORK_SOFT = '#e8eefc';
const UNDO_MS = 5000;

function Icon({b, color}: {b: ActionButton; color: string}) {
  if (b.icon === 'in') return <Ionicons name="log-in-outline" size={20} color={color} />;
  if (b.icon === 'out') return <Ionicons name="log-out-outline" size={20} color={color} />;
  return <MaterialCommunityIcons name={b.icon === 'prayer_out' ? 'mosque-outline' : 'mosque'} size={20} color={color} />;
}

export function ActionBar({
  conv,
  onTap,
  onUndo,
  onLogs,
  onError,
}: {
  conv: Conversation;
  onTap: (button: string) => Promise<{id: string; at: string}>;
  onUndo: (tapId: string, before: Conversation['lastTap']) => Promise<void>;
  onLogs: () => void;
  onError: (error: unknown) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [undo, setUndo] = useState<{tapId: string; text: string; before: Conversation['lastTap']} | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const buttons = conv.buttons || [];
  if (!buttons.length || conv.left || conv.kind !== 'group') return null;
  const filled = filledButton(conv);

  async function press(b: ActionButton) {
    if (busy) return;
    setBusy(b.id);
    const before = conv.lastTap || null;
    try {
      const tap = await onTap(b.id);
      if (timer.current) clearTimeout(timer.current);
      setUndo({tapId: tap.id, before, text: t('acts.tapped', {label: buttonLabel(b), time: tapTime(tap.at)})});
      timer.current = setTimeout(() => setUndo(null), UNDO_MS);
    } catch (error) {
      onError(error);
    } finally {
      setBusy(null);
    }
  }
  async function takeBack() {
    if (!undo) return;
    const {tapId, before} = undo;
    setUndo(null);
    try {
      await onUndo(tapId, before);
    } catch (error) {
      onError(error);
    }
  }

  return (
    <View style={styles.wrap} pointerEvents="box-none">
      <View style={[styles.row, dirStyle()]}>
        {buttons.map(b => {
          const on = filled?.button === b.id;
          const prayer = b.tone === 'prayer';
          const color = on ? '#fff' : prayer ? PRAYER : BRAND.accent;
          return (
            <Pressable
              key={b.id}
              onPress={() => press(b)}
              disabled={!!busy}
              accessibilityRole="button"
              accessibilityLabel={buttonLabel(b)}
              accessibilityState={{selected: on, busy: busy === b.id}}
              style={({pressed}) => [
                styles.btn,
                {backgroundColor: on ? (prayer ? PRAYER : BRAND.accent) : prayer ? PRAYER_SOFT : WORK_SOFT},
                (pressed || busy === b.id) && styles.pressed,
              ]}>
              <Icon b={b} color={color} />
              <Text style={[styles.label, {color}]} numberOfLines={1}>
                {buttonLabel(b)}
              </Text>
              {on ? <Text style={styles.time}>{tapTime(filled!.at)}</Text> : null}
            </Pressable>
          );
        })}
        {conv.role === 'admin' ? (
          <>
            <View style={styles.sep} />
            <Pressable onPress={onLogs} style={styles.logs} accessibilityRole="button" accessibilityLabel={t('acts.read.logs')}>
              <Ionicons name="document-text-outline" size={21} color={BRAND.sub} />
              <Text style={styles.logsText}>{t('acts.logs')}</Text>
            </Pressable>
          </>
        ) : null}
      </View>
      {undo ? (
        <View style={[styles.toast, dirStyle()]} accessibilityLiveRegion="polite">
          <Ionicons name="checkmark" size={18} color="#7fe0b0" />
          <Text style={styles.toastText} numberOfLines={1}>
            {undo.text}
          </Text>
          <Pressable onPress={takeBack} hitSlop={10} accessibilityRole="button">
            <Text style={styles.undo}>{t('acts.undo')}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {position: 'absolute', top: 8, left: 8, right: 8, zIndex: 5, elevation: 6},
  row: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 5,
    padding: 5,
    borderRadius: 22,
    backgroundColor: 'rgba(255,255,255,0.9)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(22,61,164,0.18)',
    shadowColor: '#111b21',
    shadowOpacity: 0.12,
    shadowRadius: 10,
    shadowOffset: {width: 0, height: 4},
    elevation: 6,
  },
  btn: {flex: 1, alignItems: 'center', justifyContent: 'center', gap: 1, paddingVertical: 6, paddingHorizontal: 2, borderRadius: 16, minHeight: 48},
  pressed: {opacity: 0.6},
  label: {fontSize: 11.5, fontWeight: '600'},
  time: {fontSize: 10, color: 'rgba(255,255,255,0.9)'},
  sep: {width: StyleSheet.hairlineWidth, backgroundColor: BRAND.line, marginVertical: 6},
  logs: {width: 46, alignItems: 'center', justifyContent: 'center', gap: 1},
  logsText: {fontSize: 10, fontWeight: '600', color: BRAND.sub},
  toast: {
    marginTop: 8,
    alignSelf: 'center',
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 14,
    backgroundColor: '#111b21',
    elevation: 8,
  },
  toastText: {color: '#fff', fontSize: 14, flexShrink: 1},
  undo: {color: '#8fb0ff', fontSize: 14, fontWeight: '700'},
});
