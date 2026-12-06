import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  AppState,
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {useScreenInsets} from '../screenInsets';
import {Ionicons} from '@expo/vector-icons';
import {BRAND} from '../config';
import {convTitle, personOf} from '../format';
import {openChat} from '../navigation';
import {useMessenger} from '../store';
import {Avatar} from '../components/Avatar';
import {describeShared, handOver, takeShared, type Shared} from './inbox';
import {dirStyle, fieldAlign, t} from '../i18n';

// Something shared to Durar from another app: pick the chat it goes to. Checked when the
// app starts and whenever it comes back to the front (the share sheet opens it).
export function ShareBridge() {
  const {messenger, version} = useMessenger();
  const insets = useScreenInsets();
  const [shared, setShared] = useState<Shared | null>(null);
  const [q, setQ] = useState('');
  const checking = useRef(false);

  useEffect(() => {
    const check = async () => {
      if (checking.current) return;
      checking.current = true;
      try {
        const next = await takeShared();
        if (next) {
          setQ('');
          setShared(next);
        }
      } finally {
        checking.current = false;
      }
    };
    check();
    const sub = AppState.addEventListener('change', s => {
      if (s === 'active') check();
    });
    return () => sub.remove();
  }, []);

  const chats = useMemo(() => {
    if (!shared) return [];
    const query = q.trim().toLowerCase();
    return [...messenger.convs.values()]
      .filter(
        c =>
          !c.left &&
          !(c.onlyAdminsSend && c.role !== 'admin') &&
          !(c.kind === 'direct' && messenger.isBlocked(c.peer)),
      )
      .filter(c => !query || convTitle(c, messenger.people).toLowerCase().includes(query))
      .sort(
        (a, b) =>
          Number(b.pinned) - Number(a.pinned) ||
          +new Date(b.last?.at || b.createdAt) - +new Date(a.last?.at || a.createdAt),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shared, q, version]);

  function send(id: string) {
    if (!shared) return;
    handOver(id, shared);
    setShared(null);
    openChat(id);
  }

  return (
    <Modal
      visible={!!shared}
      animationType="slide"
      onRequestClose={() => setShared(null)}>
      <View style={[styles.screen, {paddingTop: insets.top}, dirStyle()]}>
        <View style={styles.head}>
          <Pressable
            accessibilityLabel={t('cancel')}
            hitSlop={8}
            onPress={() => setShared(null)}
            style={styles.close}>
            <Ionicons name="close" size={24} color={BRAND.navy} />
          </Pressable>
          <View style={styles.headText}>
            <Text style={styles.title}>{t('share.send.to')}</Text>
            {shared ? (
              <Text style={styles.what} numberOfLines={1}>
                {describeShared(shared)}
              </Text>
            ) : null}
          </View>
        </View>
        <View style={styles.search}>
          <Ionicons name="search" size={18} color="#888" />
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder={t('share.search')}
            placeholderTextColor="#999"
            style={[styles.input, fieldAlign(q)]}
            autoCorrect={false}
          />
        </View>
        <FlatList
          data={chats}
          keyExtractor={c => c.id}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{paddingBottom: insets.bottom + 12}}
          ListEmptyComponent={<Text style={styles.empty}>{t('share.no.chats')}</Text>}
          renderItem={({item: c}) => (
            <Pressable
              style={({pressed}) => [styles.row, pressed && {backgroundColor: BRAND.bg}]}
              onPress={() => send(c.id)}>
              <Avatar
                person={c.kind === 'direct' && c.peer ? personOf(messenger.people, c.peer) : undefined}
                group={c.kind === 'group'}
                groupId={c.id}
                image={c.image || null}
                size={42}
              />
              <Text style={styles.name} numberOfLines={1}>
                {convTitle(c, messenger.people)}
              </Text>
            </Pressable>
          )}
        />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: {flex: 1, backgroundColor: '#fff'},
  head: {flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 8, gap: 6},
  close: {width: 44, height: 44, alignItems: 'center', justifyContent: 'center'},
  headText: {flex: 1},
  title: {fontSize: 18, fontWeight: '700', color: BRAND.navy},
  what: {color: '#666', marginTop: 2},
  search: {flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 12, marginBottom: 6, paddingHorizontal: 12, height: 40, borderRadius: 20, backgroundColor: '#f0f2f5'},
  input: {flex: 1, color: '#111', paddingVertical: 0},
  row: {flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10},
  name: {flex: 1, fontSize: 16, color: '#111'},
  empty: {textAlign: 'center', color: '#888', marginTop: 40},
});
