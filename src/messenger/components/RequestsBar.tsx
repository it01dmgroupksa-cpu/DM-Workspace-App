import React, {useState} from 'react';
import {ActivityIndicator, Pressable, StyleSheet, Text, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {dirStyle, t, type StringKey} from '../i18n';

// The General requests bot's two buttons, floating under the chat's header like the group action buttons:
// New request (the form) and Request history (the panel posts the newest requests into the chat). The IT support
// bot has the same bar with its own words.
export function RequestsBar({
  onNew,
  onHistory,
  labels = ['gr.new', 'gr.history'],
}: {
  onNew: () => void;
  onHistory: () => Promise<void>;
  labels?: [StringKey, StringKey];
}) {
  const [loading, setLoading] = useState(false);
  async function history() {
    if (loading) return;
    setLoading(true);
    try {
      await onHistory();
    } finally {
      setLoading(false);
    }
  }
  return (
    <View style={[styles.wrap, dirStyle()]} pointerEvents="box-none">
      <View style={styles.card}>
        <Pressable style={styles.btn} onPress={onNew} accessibilityRole="button">
          <Ionicons name="add-circle-outline" size={20} color={BRAND.accent} />
          <Text style={styles.label}>{t(labels[0])}</Text>
        </Pressable>
        <Pressable style={styles.btn} onPress={history} accessibilityRole="button" disabled={loading}>
          {loading ? <ActivityIndicator size="small" color={BRAND.accent} /> : <Ionicons name="time-outline" size={20} color={BRAND.accent} />}
          <Text style={styles.label}>{t(labels[1])}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {position: 'absolute', top: 8, left: 8, right: 8, zIndex: 5, elevation: 6},
  card: {
    flexDirection: 'row',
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
  btn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 17,
    backgroundColor: '#e8eefc',
  },
  label: {fontSize: 14, fontWeight: '700', color: BRAND.accent},
});
