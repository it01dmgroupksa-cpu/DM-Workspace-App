import React from 'react';
import {Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View} from 'react-native';
import {BRAND} from '../config';
import {dirStyle, physicalAlign, t} from '../i18n';
import {rich, runsRtl} from '../richtext';
import {scaled, useTextSize} from '../textSize';

// One message's text, to pick a part of it (a number, a name) and copy that. In the chat,
// holding a message selects the whole message, so its text can't be picked there.
export function SelectTextSheet({
  text,
  onClose,
  onCopyAll,
}: {
  text: string | null;
  onClose: () => void;
  onCopyAll: (text: string) => void;
}) {
  const size = useTextSize();
  const rtl = !!text && runsRtl(rich(text, []));
  const side = rtl ? 'right' : 'left';
  const look = [
    styles.text,
    {
      fontSize: scaled(17, size),
      lineHeight: scaled(25, size),
      // A Text swaps sides in the Arabic layout; an input doesn't (see i18n.ts).
      textAlign: Platform.OS === 'ios' ? side : physicalAlign(side),
      writingDirection: rtl ? ('rtl' as const) : ('ltr' as const),
    },
  ];
  return (
    <Modal visible={!!text} transparent animationType="fade" onRequestClose={onClose}>
      <View style={[styles.root, dirStyle()]}>
        {/* Behind the sheet, not around it: a touch on the text must reach the text. */}
        <Pressable style={[StyleSheet.absoluteFill, styles.backdrop]} onPress={onClose} accessibilityLabel={t('close')} />
        <View style={styles.sheet}>
          <Text style={styles.title}>{t('select.text')}</Text>
          <Text style={styles.hint}>{t('select.text.hint')}</Text>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.body}>
            {Platform.OS === 'ios' ? (
              // iPhone: a selectable Text only offers to copy all of it; a read-only field
              // lets a part be picked. Android is the other way round.
              <TextInput
                testID="select-text"
                value={text || ''}
                editable={false}
                multiline
                scrollEnabled={false}
                style={look}
              />
            ) : (
              <Text testID="select-text" selectable style={look}>
                {text}
              </Text>
            )}
          </ScrollView>
          <View style={styles.buttons}>
            <Pressable style={styles.button} onPress={onClose} accessibilityRole="button">
              <Text style={styles.buttonText}>{t('close')}</Text>
            </Pressable>
            <Pressable
              style={styles.button}
              accessibilityRole="button"
              onPress={() => {
                onCopyAll(text || '');
                onClose();
              }}>
              <Text style={styles.buttonText}>{t('copy.all')}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, justifyContent: 'flex-end'},
  backdrop: {backgroundColor: 'rgba(0,0,0,0.3)'},
  sheet: {
    backgroundColor: '#fff',
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingTop: 16,
    paddingBottom: 24,
    maxHeight: '75%',
  },
  title: {fontSize: 16, fontWeight: '700', color: BRAND.text, paddingHorizontal: 20},
  hint: {fontSize: 13, color: BRAND.muted, paddingHorizontal: 20, marginTop: 2},
  scroll: {flexGrow: 0, flexShrink: 1, marginTop: 8},
  body: {paddingHorizontal: 20, paddingVertical: 8},
  text: {color: BRAND.text, padding: 0},
  buttons: {flexDirection: 'row', justifyContent: 'flex-end', gap: 8, paddingHorizontal: 12, paddingTop: 8},
  button: {paddingHorizontal: 14, paddingVertical: 12},
  buttonText: {fontSize: 15.5, fontWeight: '600', color: BRAND.accent},
});
