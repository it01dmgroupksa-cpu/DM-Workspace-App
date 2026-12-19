import React from 'react';
import {Pressable, StyleSheet, Text, View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {dirStyle, language, t} from '../i18n';
import {matchCommands, type AssistantCommand} from '../assistantCommands';

// Above the message box in the Durar Assistant chat, while "/..." is typed: the commands it could be.
// Tapping one puts it in the box; the person sends it.
export function CommandSuggestions({
  commands,
  text,
  onPick,
}: {
  commands: AssistantCommand[];
  text: string;
  onPick: (command: AssistantCommand) => void;
}) {
  const found = matchCommands(commands, text);
  if (!found.length) return null;
  const ar = language() === 'ar';
  return (
    <View style={[styles.list, dirStyle()]} accessibilityRole="menu">
      {found.map(c => (
        <Pressable
          key={c.command}
          style={styles.row}
          onPress={() => onPick(c)}
          accessibilityRole="menuitem"
          accessibilityLabel={t('command.label', {command: c.command, about: ar ? c.ar : c.en})}>
          <View style={styles.badge}>
            <Ionicons name="flash-outline" size={16} color="#fff" />
          </View>
          <View style={styles.texts}>
            <Text style={styles.command}>{c.command}</Text>
            <Text style={styles.about} numberOfLines={2}>
              {ar ? c.ar : c.en}
            </Text>
          </View>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  list: {
    backgroundColor: '#fff',
    marginHorizontal: 8,
    marginTop: 6,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: BRAND.line,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  badge: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: BRAND.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  texts: {flex: 1},
  // The command itself is Latin: always left to right, also in Arabic.
  command: {color: BRAND.text, fontSize: 15, fontWeight: '600', writingDirection: 'ltr'},
  about: {color: BRAND.sub, fontSize: 13, marginTop: 1},
});
