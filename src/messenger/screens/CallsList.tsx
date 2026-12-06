import React, {memo, useCallback} from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {ASSISTANT, BRAND} from '../config';
import {isRTL, joinNames, t, type StringKey} from '../i18n';
import {dayLabel, personOf, time} from '../format';
import {useCalls} from '../calls';
import {callPeer, callRows, type CallDirection, type CallHistory, type CallRow} from '../callHistory';
import type {Messenger} from '../store';
import type {Person} from '../types';
import {Avatar} from '../components/Avatar';

// The Calls tab of the Messenger home: who called whom, newest first. Tap a row for the
// chat, the phone or camera on the right to call back.
export function CallsList({
  messenger,
  history,
  onOpen,
}: {
  messenger: Messenger;
  history: CallHistory;
  onOpen: (conversationId: string, peer: string | null) => void;
}) {
  const me = messenger.me;
  const calls = useCalls();
  const rows = callRows(history.calls, me);

  const callBack = useCallback(
    (conversationId: string, video: boolean, name: string, group: boolean) => {
      if (!calls) return;
      const live = messenger.liveCalls.get(conversationId);
      const joining = !!live && calls.current?.call?.id !== live.id;
      Alert.alert(
        video ? t('call.video') : t('call.voice'),
        joining
          ? t(video ? 'call.join.video.q' : 'call.join.voice.q', {name})
          : video
          ? t(group ? 'calls.start.video.group.q' : 'calls.start.video.q', {name})
          : t(group ? 'call.start.voice.group.q' : 'call.start.voice.q', {name}),
        [
          {text: t('cancel'), style: 'cancel'},
          {
            text: joining ? t('join') : video ? t('call.video') : t('call'),
            onPress: () =>
              joining ? calls.join(live!, video) : calls.start(conversationId, video),
          },
        ],
      );
    },
    [calls, messenger],
  );

  const render = ({item}: {item: CallRow}) => {
    const call = item.call;
    const c = messenger.convs.get(call.conversationId);
    const group = call.conversationKind === 'group';
    const peer = group ? null : callPeer(call, me, c?.peer);
    const person = peer ? personOf(messenger.people, peer) : undefined;
    const title = group
      ? c?.title || call.conversationTitle || t('group')
      : person?.name || t('call.fallback');
    const blocked = !group && messenger.isBlocked(peer);
    // Calling back needs the chat on this phone, as in the chat's own header.
    const callable =
      !!messenger.state.limits.callsEnabled &&
      !!c &&
      !c.left &&
      !blocked &&
      peer !== ASSISTANT;
    return (
      <CallItem
        id={item.key}
        conversationId={call.conversationId}
        peerUser={peer}
        title={title}
        person={person}
        group={group}
        image={c?.image || null}
        count={item.count}
        direction={item.direction}
        video={call.video}
        when={joinNames([dayLabel(call.startedAt), time(call.startedAt)])}
        callable={callable}
        onOpen={onOpen}
        onCall={callBack}
      />
    );
  };

  if (!history.loaded)
    return (
      <View style={styles.center}>
        <ActivityIndicator color={BRAND.navy} />
      </View>
    );
  return (
    <FlatList
      style={styles.list}
      data={rows}
      keyExtractor={r => r.key}
      renderItem={render}
      initialNumToRender={14}
      onEndReachedThreshold={0.5}
      onEndReached={() => history.loadMore()}
      refreshControl={
        <RefreshControl refreshing={history.refreshing} onRefresh={history.pull} />
      }
      ListFooterComponent={
        history.loadingMore ? (
          <ActivityIndicator style={styles.more} color={BRAND.muted} />
        ) : null
      }
      ListEmptyComponent={
        <View style={styles.emptyBox}>
          <Ionicons name="call-outline" size={46} color={BRAND.muted} />
          <Text style={styles.emptyTitle}>
            {history.error ? t('calls.load.failed') : t('calls.none')}
          </Text>
          <Text style={styles.empty}>
            {history.error ? t('calls.pull.retry') : t('calls.none.hint')}
          </Text>
        </View>
      }
    />
  );
}

type ItemProps = {
  id: string;
  conversationId: string;
  peerUser: string | null;
  title: string;
  person?: Person;
  group: boolean;
  image: string | null;
  count: number;
  direction: CallDirection;
  video: boolean;
  when: string;
  callable: boolean;
  onOpen: (conversationId: string, peer: string | null) => void;
  onCall: (conversationId: string, video: boolean, name: string, group: boolean) => void;
};

const ARROW: Record<
  CallDirection,
  {name: 'arrow-up' | 'arrow-down'; video: StringKey; voice: StringKey}
> = {
  outgoing: {name: 'arrow-up', video: 'calls.outgoing.video', voice: 'calls.outgoing.voice'},
  incoming: {name: 'arrow-down', video: 'calls.incoming.video', voice: 'calls.incoming.voice'},
  missed: {name: 'arrow-down', video: 'calls.missed.video', voice: 'calls.missed.voice'},
};

const CallItem = memo(function CallItem(p: ItemProps) {
  const missed = p.direction === 'missed';
  const arrow = ARROW[p.direction];
  return (
    <Pressable
      style={({pressed}) => [styles.row, pressed && {backgroundColor: BRAND.bg}]}
      onPress={() => p.onOpen(p.conversationId, p.peerUser)}
      accessibilityLabel={joinNames([
        t(p.video ? arrow.video : arrow.voice),
        p.title,
        ...(p.count > 1 ? [t('calls.count', {n: p.count})] : []),
        p.when,
      ])}>
      <Avatar person={p.person} group={p.group} groupId={p.conversationId} image={p.image} />
      <View style={styles.body}>
        <Text style={[styles.name, missed && {color: BRAND.danger}]} numberOfLines={1}>
          {p.title}
          {p.count > 1 ? ` (${p.count})` : ''}
        </Text>
        <View style={styles.line}>
          {/* Up-right for a call I made, down-left for one I got (mirrored in Arabic); red
              when missed. */}
          <Ionicons
            name={arrow.name}
            size={15}
            color={missed ? BRAND.danger : BRAND.accent}
            style={isRTL() ? styles.arrowRtl : styles.arrow}
          />
          <Text style={styles.when} numberOfLines={1}>
            {p.when}
          </Text>
        </View>
      </View>
      {p.callable ? (
        <Pressable
          hitSlop={8}
          style={styles.callBtn}
          onPress={() => p.onCall(p.conversationId, p.video, p.title, p.group)}
          accessibilityLabel={
            p.video ? t('calls.video.person', {name: p.title}) : t('calls.voice.person', {name: p.title})
          }>
          <Ionicons name={p.video ? 'videocam' : 'call'} size={22} color={BRAND.accent} />
        </Pressable>
      ) : (
        <View style={styles.callBtn}>
          <Ionicons
            name={p.video ? 'videocam-outline' : 'call-outline'}
            size={22}
            color={BRAND.muted}
          />
        </View>
      )}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  list: {flex: 1, backgroundColor: '#fff'},
  center: {flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#fff'},
  more: {padding: 16},
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: '#fff',
  },
  body: {
    flex: 1,
    gap: 3,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: BRAND.line,
  },
  name: {fontSize: 16.5, fontWeight: '600', color: BRAND.text},
  line: {flexDirection: 'row', alignItems: 'center', gap: 4},
  arrow: {transform: [{rotate: '45deg'}]},
  arrowRtl: {transform: [{rotate: '-45deg'}]},
  when: {fontSize: 13.5, color: BRAND.sub},
  callBtn: {padding: 8},
  emptyBox: {alignItems: 'center', gap: 6, paddingTop: 60, paddingHorizontal: 30},
  emptyTitle: {fontSize: 17, fontWeight: '700', color: BRAND.text},
  empty: {textAlign: 'center', color: BRAND.muted},
});
