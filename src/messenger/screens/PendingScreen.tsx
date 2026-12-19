import React, {useEffect, useState} from 'react';
import {ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {Ionicons} from '@expo/vector-icons';
import type {StackScreenProps} from '@react-navigation/stack';
import {BRAND} from '../config';
import {mirror, t} from '../i18n';
import type {MessengerStack} from '../navigation';
import {refreshPending, usePending} from '../waiting';
import {PendingRow} from '../components/PendingList';

// "Waiting for me": every approval card waiting for this person, across all approval groups, oldest first,
// with how long each has waited (the panel's lib/approvals/pending.ts). A tap opens the card in its chat.
// Opened from the ⏳ button on the chat list, and from a Durar Assistant reminder.
export function PendingScreen({navigation}: StackScreenProps<MessengerStack, 'Pending'>) {
  const pending = usePending();
  const [pulled, setPulled] = useState(false);
  // The ages count on while the screen is open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  // Fresh each time the screen comes to the front.
  useEffect(
    () =>
      navigation.addListener('focus', () => {
        setNow(Date.now());
        refreshPending().catch(() => {});
      }),
    [navigation],
  );
  const pull = async () => {
    setPulled(true);
    await refreshPending().catch(() => {});
    setNow(Date.now());
    setPulled(false);
  };
  const first = !pending.loadedAt && pending.loading;
  return (
    <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <Pressable onPress={() => navigation.goBack()} style={styles.back} accessibilityLabel={t('back')}>
          <Ionicons name="arrow-back" size={23} color="#fff" style={mirror()} />
        </Pressable>
        <Text style={styles.heading} accessibilityRole="header">
          {t('waiting.title')}
        </Text>
        {pending.items.length ? <Text style={styles.count}>{pending.items.length}</Text> : null}
      </View>
      <View style={styles.body}>
        <FlatList
          data={pending.items}
          keyExtractor={x => x.messageId}
          refreshControl={<RefreshControl refreshing={pulled} onRefresh={pull} />}
          ListHeaderComponent={pending.items.length ? <Text style={styles.hint}>{t('waiting.hint')}</Text> : null}
          ListEmptyComponent={
            first ? (
              <ActivityIndicator style={styles.spinner} color={BRAND.navy} />
            ) : (
              <Text style={styles.empty}>{pending.error ? t('waiting.error') : t('waiting.empty')}</Text>
            )
          }
          ItemSeparatorComponent={Separator}
          renderItem={({item}) => (
            <PendingRow item={item} now={now} onPress={x => navigation.navigate('Chat', {id: x.conversationId, focus: x.messageId})} />
          )}
        />
      </View>
    </SafeAreaView>
  );
}
const Separator = () => <View style={styles.separator} />;

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: BRAND.navy},
  header: {flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 6, paddingVertical: 8},
  back: {padding: 8},
  heading: {flex: 1, color: '#fff', fontSize: 18, fontWeight: '700'},
  count: {
    marginEnd: 12,
    minWidth: 22,
    textAlign: 'center',
    backgroundColor: '#fff',
    color: BRAND.navy,
    fontSize: 12.5,
    fontWeight: '700',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 11,
    overflow: 'hidden',
  },
  body: {flex: 1, backgroundColor: '#fff'},
  hint: {color: BRAND.sub, fontSize: 13, lineHeight: 18, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 6},
  empty: {color: BRAND.muted, fontSize: 15, textAlign: 'center', margin: 24},
  spinner: {margin: 24},
  separator: {height: 1, backgroundColor: BRAND.line, marginStart: 40},
});
