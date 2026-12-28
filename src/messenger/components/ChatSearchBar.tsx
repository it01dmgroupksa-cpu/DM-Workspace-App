import React, {useEffect, useState} from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import DateTimePickerModal from 'react-native-modal-datetime-picker';
import {BRAND} from '../config';
import type {ChatSearch} from '../chatSearch';
import {counter} from '../search';
import {fieldAlign, t} from '../i18n';

// How long typing must stop before the chat is searched.
export const SEARCH_WAIT = 300;

// The chat's header while searching it, as in WhatsApp: the words, "3 of 17", ▲ (an older
// match), ▼ (a newer one) and ✕. It searches as you type; Enter isn't needed. The calendar
// goes to a date in the chat.
export function ChatSearchBar({search}: {search: ChatSearch}) {
  const [text, setText] = useState(search.typed);
  const [picking, setPicking] = useState(false);
  // The day picked last: the calendar opens there again.
  const [day, setDay] = useState<Date | null>(null);
  const {setQuery} = search;
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), SEARCH_WAIT);
    return () => clearTimeout(timer);
  }, [text, setQuery]);
  const {index, total, query} = search;
  const canOlder = index >= 0 && index < total - 1;
  const canNewer = index > 0;
  return (
    <View>
      <View style={styles.header}>
        <Pressable onPress={search.close} style={styles.btn} accessibilityLabel={t('search.close')}>
          <Ionicons name="close" size={24} color="#fff" />
        </Pressable>
        <TextInput
          autoFocus
          style={[styles.input, fieldAlign(text)]}
          value={text}
          onChangeText={setText}
          // Enter searches at once (it isn't needed).
          onSubmitEditing={() => setQuery(text.trim())}
          returnKeyType="search"
          placeholder={t('search.chat')}
          placeholderTextColor="#c7d2e0"
          accessibilityLabel={t('search.chat')}
        />
        {query ? (
          search.searching && !total ? (
            <ActivityIndicator size="small" color="#c7d2e0" style={styles.count} />
          ) : (
            <Text style={styles.count} accessibilityLiveRegion="polite">
              {counter(index, total)}
            </Text>
          )
        ) : null}
        <Pressable
          onPress={() => {
            Keyboard.dismiss();
            setPicking(true);
          }}
          disabled={search.dating}
          style={styles.btn}
          accessibilityLabel={t('search.date')}>
          {search.dating ? (
            <ActivityIndicator size="small" color="#c7d2e0" />
          ) : (
            <Ionicons name="calendar-outline" size={21} color="#fff" />
          )}
        </Pressable>
        <Pressable
          onPress={() => search.step('older')}
          disabled={!canOlder}
          style={styles.btn}
          accessibilityLabel={t('search.older')}
          accessibilityState={{disabled: !canOlder}}>
          <Ionicons name="chevron-up" size={22} color={canOlder ? '#fff' : DIM} />
        </Pressable>
        <Pressable
          onPress={() => search.step('newer')}
          disabled={!canNewer}
          style={styles.btn}
          accessibilityLabel={t('search.newer')}
          accessibilityState={{disabled: !canNewer}}>
          <Ionicons name="chevron-down" size={22} color={canNewer ? '#fff' : DIM} />
        </Pressable>
      </View>
      {picking ? (
        <DateTimePickerModal
          isVisible
          mode="date"
          display={Platform.OS === 'ios' ? 'inline' : 'default'}
          date={day || new Date()}
          maximumDate={new Date()}
          isDarkModeEnabled={false}
          themeVariant="light"
          confirmTextIOS={t('search.date.go')}
          cancelTextIOS={t('cancel')}
          onConfirm={picked => {
            setPicking(false);
            setDay(picked);
            search.goToDate(picked);
          }}
          onCancel={() => setPicking(false)}
        />
      ) : null}
      {search.dateNote ? (
        <View style={styles.note} accessibilityLiveRegion="polite">
          <Ionicons name="calendar-outline" size={14} color={BRAND.sub} />
          <Text style={styles.noteText}>{search.dateNote}</Text>
        </View>
      ) : null}
      {search.phoneOnly ? (
        <View style={styles.note}>
          <Ionicons name="phone-portrait-outline" size={14} color={BRAND.sub} />
          <Text style={styles.noteText}>{t('search.phone.only')}</Text>
        </View>
      ) : null}
    </View>
  );
}

const DIM = 'rgba(255,255,255,0.35)';
const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: BRAND.navy,
    paddingHorizontal: 4,
    paddingVertical: 6,
    minHeight: 56,
  },
  btn: {padding: 9},
  input: {flex: 1, color: '#fff', fontSize: 16, paddingVertical: 8},
  count: {color: '#c7d2e0', fontSize: 13, marginHorizontal: 4},
  note: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 5,
    backgroundColor: '#fff8e1',
    borderBottomWidth: 1,
    borderBottomColor: BRAND.line,
  },
  noteText: {color: BRAND.sub, fontSize: 12.5},
});
