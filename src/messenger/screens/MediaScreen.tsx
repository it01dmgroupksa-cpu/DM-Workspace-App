import React, {useCallback, useEffect, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {Ionicons} from '@expo/vector-icons';
import {useFocusEffect} from '@react-navigation/native';
import type {StackScreenProps} from '@react-navigation/stack';
import {BRAND} from '../config';
import {flipIcon, mirror, t, type StringKey} from '../i18n';
import {clock, convTitle, dayLabel, fileSize, personOf} from '../format';
import {saveFile} from '../downloads';
import {
  fetchMedia,
  hostOf,
  isPdf,
  isVideo,
  linksOf,
  notAvailable,
  type Cursor,
  type MediaCounts,
  type MediaFile,
  type MediaKind,
} from '../media';
import {useMessenger} from '../store';
import type {MessengerStack} from '../navigation';
import type {Message} from '../types';
import {MediaViewer} from '../components/MediaViewer';
import {ForwardModal} from './ChatScreen';

type List = {
  items: Message[];
  cursor: Cursor | null;
  more: boolean;
  loaded: boolean;
  loading: boolean;
  error?: string;
};
const EMPTY: List = {items: [], cursor: null, more: false, loaded: false, loading: false};
const TABS: {kind: MediaKind; label: StringKey; none: StringKey}[] = [
  {kind: 'media', label: 'media.tab', none: 'media.none'},
  {kind: 'docs', label: 'docs.tab', none: 'docs.none'},
  {kind: 'links', label: 'links.tab', none: 'links.none'},
];
const COLUMNS = 3;

// "Media, links and docs" of one chat, from contact or group info: photos and videos in a grid,
// documents, and links, newest first, a page at a time (the panel's messages.media).
export function MediaScreen({
  route,
  navigation,
}: StackScreenProps<MessengerStack, 'Media'>) {
  const {id} = route.params;
  const {messenger} = useMessenger();
  const me = messenger.me;
  const c = messenger.convs.get(id);
  const {width} = useWindowDimensions();
  const [tab, setTab] = useState<MediaKind>(route.params.tab || 'media');
  const [lists, setLists] = useState<Record<MediaKind, List>>({
    media: EMPTY,
    docs: EMPTY,
    links: EMPTY,
  });
  const [counts, setCounts] = useState<MediaCounts | undefined>();
  const [viewing, setViewing] = useState<Message | null>(null);
  const [forwarding, setForwarding] = useState<Message | null>(null);
  const listsRef = useRef(lists);
  listsRef.current = lists;
  const busy = useRef<Set<MediaKind>>(new Set());

  const load = useCallback(
    async (kind: MediaKind, older = false) => {
      const now = listsRef.current[kind];
      if (busy.current.has(kind) || (older && (!now.more || !now.cursor))) return;
      busy.current.add(kind);
      const patch = (p: Partial<List> | ((l: List) => Partial<List>)) =>
        setLists(s => ({
          ...s,
          [kind]: {...s[kind], ...(typeof p === 'function' ? p(s[kind]) : p)},
        }));
      patch({loading: true, error: undefined});
      try {
        const page = await fetchMedia(
          messenger.people,
          id,
          kind,
          older && now.cursor ? {before: now.cursor} : {},
        );
        if (page.counts) setCounts(page.counts);
        patch(l => {
          const seen = new Set(older ? l.items.map(m => m.id) : []);
          return {
            items: [...(older ? l.items : []), ...page.messages.filter(m => !seen.has(m.id))],
            cursor: page.cursor,
            more: page.more,
            loaded: true,
            loading: false,
          };
        });
      } catch (error: any) {
        patch({
          loading: false,
          error: notAvailable(error)
            ? t('needs.server.update')
            : error?.message || t('check.connection'),
        });
      } finally {
        busy.current.delete(kind);
      }
    },
    [messenger, id],
  );
  useEffect(() => {
    if (!listsRef.current[tab].loaded) load(tab);
  }, [tab, load]);

  // Messages from people I blocked stay hidden here as in the chat.
  const visible = (items: Message[]) =>
    items.filter(m => m.sender === me || !messenger.isBlocked(m.sender));
  const goTo = (m: Message) => navigation.popTo('Chat', {id, focus: m.id});
  // A PDF opens in the viewer; another file is saved only when the panel allows it (as Bubble does).
  const openDoc = (m: Message) => {
    const f = m.file!;
    if (isPdf(f)) return setViewing(m);
    if (f.canDownload === false) return Alert.alert(t('downloads.not.permitted'));
    saveFile(f).catch(error => Alert.alert(t('download'), error.message));
  };
  const from = (m: Message) =>
    m.sender === me ? t('you') : personOf(messenger.people, m.sender).name;

  const list = lists[tab];
  const shown = visible(list.items);
  const none = t(TABS.find(x => x.kind === tab)!.none);
  const footer =
    list.loading ? (
      <ActivityIndicator style={{margin: 20}} color={BRAND.navy} />
    ) : list.error ? (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>{list.error}</Text>
        <Pressable onPress={() => load(tab, list.loaded)} style={styles.retry}>
          <Text style={styles.retryText}>{t('try.again')}</Text>
        </Pressable>
      </View>
    ) : list.loaded && !shown.length ? (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>{none}</Text>
      </View>
    ) : null;
  const more = () => load(tab, true);
  const cell = Math.floor((width - (COLUMNS - 1) * 2) / COLUMNS);
  const links = shown.flatMap(m =>
    linksOf(m.body).map((url, i) => ({key: `${m.id}:${i}`, url, m})),
  );

  return (
    <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <Pressable
          onPress={() => navigation.goBack()}
          style={{padding: 8}}
          accessibilityLabel={t('back')}>
          <Ionicons name="arrow-back" size={23} color="#fff" style={mirror()} />
        </Pressable>
        <Text style={styles.heading} numberOfLines={1}>
          {c ? convTitle(c, messenger.people) : t('media.links.docs')}
        </Text>
      </View>
      <View style={styles.tabs}>
        {TABS.map(x => (
          <Pressable
            key={x.kind}
            style={[styles.tab, tab === x.kind && styles.tabOn]}
            onPress={() => setTab(x.kind)}
            accessibilityRole="tab"
            accessibilityState={{selected: tab === x.kind}}>
            <Text style={[styles.tabText, tab === x.kind && styles.tabTextOn]}>
              {t(x.label)}
            </Text>
          </Pressable>
        ))}
      </View>
      <View style={styles.body}>
        {tab === 'media' ? (
          <FlatList
            key="media"
            data={shown}
            numColumns={COLUMNS}
            keyExtractor={m => m.id}
            columnWrapperStyle={{gap: 2}}
            contentContainerStyle={{gap: 2}}
            onEndReached={more}
            onEndReachedThreshold={0.6}
            ListFooterComponent={footer}
            renderItem={({item}) => (
              <Pressable
                onPress={() => setViewing(item)}
                onLongPress={() => goTo(item)}
                accessibilityLabel={isVideo(item.file) ? t('video') : t('photo')}>
                <Thumb m={item} size={cell} />
              </Pressable>
            )}
          />
        ) : tab === 'docs' ? (
          <FlatList
            key="docs"
            data={shown}
            keyExtractor={m => m.id}
            onEndReached={more}
            onEndReachedThreshold={0.6}
            ListFooterComponent={footer}
            renderItem={({item}) => {
              const f = item.file!;
              return (
                <Pressable
                  style={styles.row}
                  onPress={() => openDoc(item)}
                  onLongPress={() => goTo(item)}>
                  <View style={styles.docIcon}>
                    <Ionicons
                      name={isPdf(f) ? 'document-text' : 'document'}
                      size={24}
                      color={BRAND.accent}
                    />
                  </View>
                  <View style={{flex: 1}}>
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {f.name}
                    </Text>
                    <Text style={styles.small} numberOfLines={1}>
                      {isPdf(f) ? 'PDF · ' : ''}
                      {fileSize(f.size)} · {dayLabel(item.createdAt)} · {from(item)}
                    </Text>
                  </View>
                  {isPdf(f) ? (
                    <Ionicons name="eye-outline" size={20} color={BRAND.sub} />
                  ) : f.canDownload !== false ? (
                    <Ionicons name="download-outline" size={20} color={BRAND.sub} />
                  ) : null}
                </Pressable>
              );
            }}
          />
        ) : (
          <FlatList
            key="links"
            data={links}
            keyExtractor={l => l.key}
            onEndReached={more}
            onEndReachedThreshold={0.6}
            ListFooterComponent={footer}
            renderItem={({item}) => (
              // Tap opens the link; hold goes to the message in the chat.
              <Pressable
                style={styles.row}
                onPress={() => Linking.openURL(item.url).catch(() => {})}
                onLongPress={() => goTo(item.m)}
                accessibilityRole="link">
                <View style={styles.docIcon}>
                  <Ionicons name="link" size={22} color={BRAND.accent} />
                </View>
                <View style={{flex: 1}}>
                  <Text style={styles.rowTitle} numberOfLines={1}>
                    {hostOf(item.url)}
                  </Text>
                  <Text style={styles.link} numberOfLines={1}>
                    {item.url}
                  </Text>
                  {item.m.body.trim() !== item.url ? (
                    <Text style={styles.small} numberOfLines={2}>
                      {item.m.body.replace(/\s+/g, ' ').trim()}
                    </Text>
                  ) : null}
                  <Text style={styles.small} numberOfLines={1}>
                    {from(item.m)} · {dayLabel(item.m.createdAt)}
                  </Text>
                </View>
              </Pressable>
            )}
          />
        )}
      </View>
      <MediaViewer
        start={viewing}
        items={viewing && tab === 'media' ? [...visible(lists.media.items)].reverse() : undefined}
        latest
        total={counts?.media}
        onClose={() => setViewing(null)}
        onForward={setForwarding}
        onGoTo={m => {
          setViewing(null);
          goTo(m);
        }}
        overlay={
          viewing ? (
            <ForwardModal message={forwarding} onClose={() => setForwarding(null)} />
          ) : null
        }
      />
      {viewing ? null : (
        <ForwardModal message={forwarding} onClose={() => setForwarding(null)} />
      )}
    </SafeAreaView>
  );
}

// A square of the grid: the photo, or a video's poster frame (when the panel has one) with its
// length.
function Thumb({m, size}: {m: Message; size: number}) {
  const f = m.file as MediaFile;
  const video = isVideo(f);
  const uri = video ? f.thumbnail : f.url;
  return (
    <View style={[styles.thumb, {width: size, height: size}]}>
      {uri ? (
        <Image
          source={{uri}}
          style={StyleSheet.absoluteFill}
          resizeMode="cover"
          // Decoded at the square's size, not the photo's (Android), so a long grid stays light.
          resizeMethod="resize"
        />
      ) : null}
      {video ? (
        <View style={styles.videoTag}>
          <Ionicons name="videocam" size={13} color="#fff" />
          {f.duration ? <Text style={styles.videoText}>{clock(f.duration)}</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

// The row on contact and group info: how many there are, and the latest photos and videos. It
// opens the screen above.
export function MediaRow({
  conversationId,
  onOpen,
}: {
  conversationId: string;
  onOpen: () => void;
}) {
  const {messenger} = useMessenger();
  const me = messenger.me;
  const [state, setState] = useState<{counts?: MediaCounts; latest: Message[]} | null>(null);
  useFocusEffect(
    useCallback(() => {
      let live = true;
      fetchMedia(messenger.people, conversationId, 'media', {limit: 6})
        .then(page => live && setState({counts: page.counts, latest: page.messages}))
        .catch(() => live && setState(s => s || {latest: []}));
      return () => {
        live = false;
      };
    }, [messenger, conversationId]),
  );
  const counts = state?.counts;
  const total = counts ? counts.media + counts.docs + counts.links : undefined;
  const latest = (state?.latest || []).filter(
    m => m.sender === me || !messenger.isBlocked(m.sender),
  );
  return (
    <Pressable style={styles.mediaRow} onPress={onOpen}>
      <View style={styles.mediaHead}>
        <Text style={[styles.rowTitle, {flex: 1, fontWeight: '400'}]}>
          {t('media.links.docs')}
        </Text>
        {total !== undefined ? <Text style={styles.small}>{total}</Text> : null}
        <Ionicons name={flipIcon('chevron-forward')} size={18} color={BRAND.muted} />
      </View>
      {latest.length ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{gap: 6, paddingHorizontal: 16}}>
          {latest.map(m => (
            <Pressable key={m.id} onPress={onOpen}>
              <Thumb m={m} size={76} />
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: BRAND.navy},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 6,
    paddingVertical: 8,
  },
  heading: {color: '#fff', fontSize: 18, fontWeight: '700', flex: 1},
  tabs: {flexDirection: 'row', backgroundColor: BRAND.navy},
  tab: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 11,
    borderBottomWidth: 3,
    borderBottomColor: 'transparent',
  },
  tabOn: {borderBottomColor: '#fff'},
  tabText: {color: '#c7d2e0', fontWeight: '600', fontSize: 14.5},
  tabTextOn: {color: '#fff'},
  body: {flex: 1, backgroundColor: '#fff'},
  thumb: {
    backgroundColor: '#1f2c34',
    borderRadius: 2,
    overflow: 'hidden',
    justifyContent: 'flex-end',
  },
  videoTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    padding: 5,
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  videoText: {color: '#fff', fontSize: 11.5, fontWeight: '600'},
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: BRAND.line,
  },
  docIcon: {
    width: 44,
    height: 44,
    borderRadius: 8,
    backgroundColor: BRAND.accentSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowTitle: {fontSize: 15.5, color: BRAND.text, fontWeight: '600'},
  link: {fontSize: 13.5, color: BRAND.read},
  small: {fontSize: 13, color: BRAND.muted},
  empty: {alignItems: 'center', padding: 32, gap: 12},
  emptyText: {color: BRAND.muted, fontSize: 15, textAlign: 'center'},
  retry: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 18,
    backgroundColor: BRAND.accentSoft,
  },
  retryText: {color: BRAND.accent, fontWeight: '600'},
  mediaRow: {backgroundColor: '#fff', marginTop: 10, paddingBottom: 12},
  mediaHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
});
