import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {SafeAreaView, useSafeAreaInsets} from 'react-native-safe-area-context';
import {GestureHandlerRootView} from 'react-native-gesture-handler';
import {Ionicons} from '@expo/vector-icons';
import type {StackScreenProps} from '@react-navigation/stack';
import {BRAND} from '../config';
import {mirror, t} from '../i18n';
import {useMessenger} from '../store';
import {useCalls} from '../calls';
import type {MessengerStack} from '../navigation';
import type {Conversation, Message, MessageLocation} from '../types';
import {Bubble} from '../components/Bubble';
import {Composer, type PickedFile} from '../components/Composer';
import {MediaViewer} from '../components/MediaViewer';
import {Sheet} from '../components/Sheet';
import {captionOf} from '../photo/files';
import type {Sticker} from '../stickers/library';
import {
  deleteList,
  discardSend,
  knownList,
  knownSends,
  loadSends,
  onBroadcasts,
  pendingFor,
  pendingMessage,
  retrySend,
  sendBroadcast,
  type BroadcastInput,
  type BroadcastSend,
} from '../broadcasts';
import ChatPattern from '../components/ChatPattern';

type Row = {key: string; m: Message; send?: BroadcastSend; progress?: number};
const noop = () => {};

// One broadcast list, as WhatsApp shows it: what I sent to it (each send once, with how many have it and
// have read it) and a composer. Each send arrives privately in every recipient's chat with me.
export function BroadcastScreen({route, navigation}: StackScreenProps<MessengerStack, 'Broadcast'>) {
  const {id} = route.params;
  const {messenger} = useMessenger();
  const calls = useCalls();
  const insets = useSafeAreaInsets();
  const me = messenger.me;
  const limits = messenger.state.limits;
  const [, setTick] = useState(0);
  const [loading, setLoading] = useState(!knownSends(id));
  const [error, setError] = useState('');
  const [menu, setMenu] = useState(false);
  const [viewing, setViewing] = useState<Message | null>(null);
  useEffect(() => onBroadcasts(() => setTick(n => n + 1)), []);
  const load = useCallback(async () => {
    try {
      await loadSends(id);
      setError('');
    } catch (e: any) {
      setError(e?.message || '');
    } finally {
      setLoading(false);
    }
  }, [id]);
  useEffect(() => navigation.addListener('focus', load), [navigation, load]);

  const list = knownList(id);
  const page = knownSends(id);
  const pending = pendingFor(id);
  const rows: Row[] = useMemo(
    () => [
      // Newest first: the list is inverted, so the newest sits on the composer.
      ...pending
        .slice()
        .reverse()
        .map(p => ({key: 'p' + p.clientId, m: pendingMessage(p, me), progress: p.progress})),
      ...(page?.items || []).map(s => ({key: s.clientId, m: s.message, send: s})),
    ],
    // pending and page are rebuilt on every change (onBroadcasts re-renders).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pending.map(p => p.clientId + (p.failed ? 'f' : '') + (p.progress ?? '')).join(), page, me],
  );

  // Bubble shows ticks from its chat: a stand-in "chat" per send, blue once everyone read it.
  const chatOf = useCallback(
    (send?: BroadcastSend): Conversation => ({
      id: 'broadcast:' + id,
      kind: 'direct',
      title: list?.name || '',
      peer: null,
      role: 'member',
      pinned: false,
      archived: false,
      unread: 0,
      memberCount: 2,
      createdAt: list?.createdAt || '',
      othersReadAt: send && send.sent && send.read >= send.sent ? send.at : null,
      othersDeliveredAt: send && send.sent && send.delivered >= send.sent ? send.at : null,
    }),
    [id, list?.name, list?.createdAt],
  );

  function guard(fn: () => void) {
    try {
      fn();
    } catch (e: any) {
      Alert.alert(t('broadcast.lists'), e?.message);
    }
  }
  const send = (text: string) => guard(() => sendBroadcast(id, {body: text}, limits.fileBytes));
  function sendFiles(files: PickedFile[], voice: boolean, _target: string, caption = '') {
    files.forEach((f, i) => {
      const own = captionOf(f, i, caption);
      guard(() => sendBroadcast(id, {body: own.caption, file: {...own.file, voice}}, limits.fileBytes));
    });
  }
  const sendPoll = (poll: {question: string; options: string[]; multiple: boolean}) =>
    guard(() => sendBroadcast(id, {poll}, limits.fileBytes));
  const sendLocation = (location: MessageLocation) =>
    guard(() => sendBroadcast(id, {location}, limits.fileBytes));
  async function sendSticker(sticker: Sticker) {
    try {
      messenger.stickers.used(sticker.id);
      if (sticker.source === 'company')
        return sendBroadcast(
          id,
          {sticker: true, companySticker: sticker.id.slice('company:'.length), preview: sticker.uri},
          limits.fileBytes,
        );
      const file = await messenger.stickers.fileFor(sticker);
      sendBroadcast(id, {sticker: true, file: {...file, voice: false}}, limits.fileBytes);
    } catch (e: any) {
      Alert.alert(t('sticker'), e?.message);
    }
  }
  function onRetry(m: Message) {
    if (!m.clientId) return;
    Alert.alert(t('broadcast.lists'), m.error || undefined, [
      {text: t('retry'), onPress: () => retrySend(m.clientId!)},
      {text: t('broadcast.discard'), style: 'destructive', onPress: () => discardSend(m.clientId!)},
      {text: t('cancel'), style: 'cancel'},
    ]);
  }
  function confirmDelete() {
    if (!list) return;
    Alert.alert(t('broadcast.delete.q', {name: list.name}), t('broadcast.delete.body'), [
      {text: t('cancel'), style: 'cancel'},
      {
        text: t('delete'),
        style: 'destructive',
        onPress: async () => {
          try {
            await deleteList(id);
            navigation.goBack();
          } catch (e: any) {
            Alert.alert(t('broadcast.lists'), e?.message);
          }
        },
      },
    ]);
  }

  const people = messenger.people;
  const renderItem = useCallback(
    ({item}: {item: Row}) => (
      <View>
        <Bubble
          m={item.m}
          me={me}
          conv={chatOf(item.send)}
          people={people}
          first
          onSelect={noop}
          onView={setViewing}
          onQuote={noop}
          onRetry={onRetry}
          onCallBack={noop}
          onOriginal={noop}
          progress={item.progress}
        />
        {item.send ? (
          <Text style={styles.stats}>
            {t('broadcast.stats', {d: item.send.delivered, n: item.send.sent, r: item.send.read})}
          </Text>
        ) : null}
      </View>
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [me, people, chatOf],
  );

  return (
    <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <Pressable onPress={() => navigation.goBack()} style={{padding: 8}} accessibilityLabel={t('back')}>
          <Ionicons name="arrow-back" size={23} color="#fff" style={mirror()} />
        </Pressable>
        <Pressable
          style={styles.titleBox}
          onPress={() => navigation.navigate('NewChat', {broadcast: id})}
          accessibilityLabel={t('broadcast.edit')}>
          <View style={styles.icon}>
            <Ionicons name="megaphone" size={18} color="#fff" />
          </View>
          <View style={{flex: 1, minWidth: 0}}>
            <Text style={styles.heading} numberOfLines={1}>
              {list?.name || t('broadcast.lists')}
            </Text>
            {list ? (
              <Text style={styles.sub} numberOfLines={1}>
                {list.members.map(u => people.get(u)?.name || u).join(', ')}
              </Text>
            ) : null}
          </View>
        </Pressable>
        <Pressable onPress={() => setMenu(true)} style={{padding: 8}} accessibilityLabel={t('broadcast.edit')}>
          <Ionicons name="ellipsis-vertical" size={21} color="#fff" />
        </Pressable>
      </View>
      <KeyboardAvoidingView style={{flex: 1}} behavior="padding" keyboardVerticalOffset={-insets.bottom}>
        <GestureHandlerRootView style={styles.chat}>
          <ChatPattern />
          {loading && !rows.length ? <ActivityIndicator style={{marginTop: 30}} color={BRAND.navy} /> : null}
          <FlatList
            inverted
            data={rows}
            keyExtractor={r => r.key}
            renderItem={renderItem}
            contentContainerStyle={{paddingVertical: 8}}
            ListFooterComponent={
              <View>
                {page?.more ? (
                  <Pressable style={styles.older} onPress={() => loadSends(id, true).catch(noop)}>
                    <Text style={styles.olderText}>{t('broadcast.older')}</Text>
                  </Pressable>
                ) : null}
                <View style={styles.note}>
                  <Ionicons name="megaphone-outline" size={16} color={BRAND.sub} />
                  <Text style={styles.noteText}>
                    {error ||
                      `${t('broadcast.recipients', {n: list?.members.length ?? 0})}. ${t('broadcast.empty')}`}
                  </Text>
                </View>
              </View>
            }
          />
        </GestureHandlerRootView>
        <SafeAreaView edges={['bottom']} style={{backgroundColor: '#f0f2f5'}}>
          <Composer
            conversationId={'broadcast:' + id}
            replyTo={null}
            editing={null}
            me={me}
            people={people}
            inCall={!!calls.current}
            onCancel={noop}
            onSend={send}
            onFiles={sendFiles}
            onPoll={sendPoll}
            onLocation={sendLocation}
            maxLength={limits.body}
            stickers={messenger.stickers}
            onSticker={sendSticker}
            onTyping={noop}
          />
        </SafeAreaView>
      </KeyboardAvoidingView>
      <MediaViewer start={viewing} onClose={() => setViewing(null)} />
      <Sheet
        visible={menu}
        onClose={() => setMenu(false)}
        items={[
          {label: t('broadcast.edit'), icon: 'create-outline', onPress: () => navigation.navigate('NewChat', {broadcast: id})},
          {label: t('delete'), icon: 'trash-outline', danger: true, onPress: confirmDelete},
        ]}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: BRAND.navy},
  header: {flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 6, paddingVertical: 8},
  titleBox: {flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 0},
  icon: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: BRAND.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heading: {color: '#fff', fontSize: 17, fontWeight: '700'},
  sub: {color: '#c7d2e0', fontSize: 12.5},
  chat: {flex: 1, backgroundColor: BRAND.chat},
  stats: {alignSelf: 'flex-end', marginEnd: 14, marginTop: -2, marginBottom: 6, fontSize: 11.5, color: BRAND.muted},
  older: {alignSelf: 'center', padding: 10},
  olderText: {color: BRAND.accent, fontWeight: '600'},
  note: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'flex-start',
    alignSelf: 'center',
    maxWidth: 320,
    margin: 12,
    padding: 10,
    borderRadius: 8,
    backgroundColor: '#fff8d6',
  },
  noteText: {flex: 1, fontSize: 12.5, lineHeight: 17, color: BRAND.sub, textAlign: 'center'},
});
