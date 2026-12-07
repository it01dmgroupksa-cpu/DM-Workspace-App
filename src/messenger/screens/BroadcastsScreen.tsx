import React, {useCallback, useEffect, useState} from 'react';
import {ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {Ionicons} from '@expo/vector-icons';
import type {StackScreenProps} from '@react-navigation/stack';
import {BRAND} from '../config';
import {mirror, t} from '../i18n';
import {useMessenger} from '../store';
import type {MessengerStack} from '../navigation';
import {knownLists, lastText, loadLists, onBroadcasts, type BroadcastList} from '../broadcasts';
import {listTime} from '../format';

// My broadcast lists (WhatsApp's "Broadcast lists"): open one to send to everyone on it, or make a new one.
export function BroadcastsScreen({navigation}: StackScreenProps<MessengerStack, 'Broadcasts'>) {
  const {messenger} = useMessenger();
  const [lists, setLists] = useState<BroadcastList[]>(knownLists);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      await loadLists(messenger.people);
      setError('');
    } catch (e: any) {
      setError(e?.message || '');
    } finally {
      setLoading(false);
    }
  }, [messenger]);
  useEffect(() => onBroadcasts(() => setLists(knownLists())), []);
  useEffect(() => navigation.addListener('focus', refresh), [navigation, refresh]);

  const names = (l: BroadcastList) =>
    l.members.map(u => messenger.people.get(u)?.name?.split(' ')[0] || u).join(', ');
  return (
    <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <Pressable onPress={() => navigation.goBack()} style={{padding: 8}} accessibilityLabel={t('back')}>
          <Ionicons name="arrow-back" size={23} color="#fff" style={mirror()} />
        </Pressable>
        <Text style={[styles.heading, {flex: 1}]}>{t('broadcast.lists')}</Text>
      </View>
      <View style={styles.body}>
        <FlatList
          data={lists}
          keyExtractor={l => l.id}
          refreshControl={<RefreshControl refreshing={loading && !!lists.length} onRefresh={refresh} />}
          ListHeaderComponent={<Text style={styles.hint}>{t('broadcast.hint')}</Text>}
          ListEmptyComponent={
            loading ? (
              <ActivityIndicator style={{margin: 24}} color={BRAND.navy} />
            ) : (
              <Text style={styles.empty}>{error || t('broadcast.none')}</Text>
            )
          }
          renderItem={({item}) => (
            <Pressable
              style={({pressed}) => [styles.row, pressed && {backgroundColor: BRAND.bg}]}
              onPress={() => navigation.navigate('Broadcast', {id: item.id})}>
              <View style={styles.icon}>
                <Ionicons name="megaphone" size={22} color="#fff" />
              </View>
              <View style={{flex: 1, minWidth: 0}}>
                <View style={styles.line}>
                  <Text style={styles.name} numberOfLines={1}>
                    {item.name}
                  </Text>
                  {item.last ? <Text style={styles.when}>{listTime(item.last.at)}</Text> : null}
                </View>
                <Text style={styles.sub} numberOfLines={1}>
                  {item.last
                    ? lastText(item.last, messenger.me, messenger.people)
                    : `${t('broadcast.recipients', {n: item.members.length})}: ${names(item)}`}
                </Text>
              </View>
            </Pressable>
          )}
        />
        <Pressable
          style={styles.fab}
          onPress={() => navigation.navigate('NewChat', {broadcast: 'new'})}
          accessibilityLabel={t('new.broadcast')}>
          <Ionicons name="add" size={28} color="#fff" />
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: BRAND.navy},
  header: {flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 6, paddingVertical: 8},
  heading: {color: '#fff', fontSize: 18, fontWeight: '700'},
  body: {flex: 1, backgroundColor: '#fff'},
  hint: {color: BRAND.sub, fontSize: 13.5, lineHeight: 19, padding: 16, paddingBottom: 8, textAlign: 'center'},
  empty: {color: BRAND.muted, fontSize: 15, textAlign: 'center', margin: 24},
  row: {flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 10},
  icon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: BRAND.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  line: {flexDirection: 'row', alignItems: 'center', gap: 8},
  name: {flex: 1, fontSize: 16.5, fontWeight: '600', color: BRAND.text},
  when: {fontSize: 12, color: BRAND.muted},
  sub: {fontSize: 14, color: BRAND.sub, marginTop: 2},
  fab: {
    position: 'absolute',
    end: 20,
    bottom: 26,
    width: 58,
    height: 58,
    borderRadius: 29,
    backgroundColor: BRAND.accent,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 4,
  },
});
