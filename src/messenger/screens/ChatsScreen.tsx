import React, {
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  AppState,
  FlatList,
  Platform,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  Vibration,
  View,
} from 'react-native';
import {GestureHandlerRootView} from 'react-native-gesture-handler';
import Swipeable from 'react-native-gesture-handler/Swipeable';
import {SafeAreaView} from 'react-native-safe-area-context';
import {Ionicons} from '@expo/vector-icons';
import type {StackScreenProps} from '@react-navigation/stack';
import {relay} from '../api';
import {ASSISTANT, BRAND} from '../config';
import {
  chatMatches,
  convTitle,
  dayLabel,
  lastTicks,
  listTime,
  muted,
  online,
  personOf,
  preview,
  time,
  typingText,
  type ChatFilter,
} from '../format';
import {useMessenger} from '../store';
import {fieldAlign, isRTL, mirror, t, type StringKey} from '../i18n';
import {chooseLanguage, confirmSignOut} from '../settingsActions';
import {BRAND_KEY, thisPhone} from '../batteryGuide';
import {ChatRowsSkeleton} from '../components/Skeleton';
import {StandaloneContext, type MessengerStack} from '../navigation';
import {useChatSession} from '../session';
import type {Conversation, Message, Person} from '../types';
import {Avatar} from '../components/Avatar';
import {Sheet, type SheetItem} from '../components/Sheet';
import {ConnectionBar} from '../components/ConnectionBar';
import {NotificationsOffBar} from '../components/NotificationsOffBar';
import {useCallHistory} from '../callHistory';
import {CallsList} from './CallsList';
import {ServicesList} from './ServicesList';
import {serviceChats, servicesUnread} from '../services';
import {NowPlaying} from '../components/NowPlaying';
import {useStatusPill} from '../components/StatusPill';
import {askCallCheck} from '../callCheck';
import {markChatsList} from '../diagnostics';
import {Highlight} from '../components/Highlight';
import {
  findRanges,
  localHits,
  mergeHits,
  messageMatch,
  MIN_QUERY,
  newestFirst,
  normalize,
  searchName,
  snippet,
} from '../search';
import {emojify} from '../components/Emoji';
import {usePending} from '../waiting';

// How long typing pauses before the phone's saved messages are read for a search.
const SCAN_WAIT = 250;
type Hit = {
  id: string;
  conversationId: string;
  sender: string;
  body: string;
  createdAt: string;
  // A photo's or document's name, and whether the text or the name matched.
  file?: string | null;
  match?: 'text' | 'file';
};

export function ChatsScreen({
  navigation,
}: StackScreenProps<MessengerStack, 'Chats'>) {
  const {messenger, version} = useMessenger();
  const me = messenger.me;
  const standalone = useContext(StandaloneContext);
  const {signOut} = useChatSession();
  const [archived, setArchived] = useState(false);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [menuFor, setMenuFor] = useState<Conversation | null>(null);
  const [newMenu, setNewMenu] = useState(false);
  const [moreMenu, setMoreMenu] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<ChatFilter>('all');
  // A message search on its way: "Searching…" instead of "No chats found."
  const [searching, setSearching] = useState(false);
  // The panel couldn't be asked (offline, an error): the messages found are this phone's.
  const [phoneOnly, setPhoneOnly] = useState(false);
  const list = useRef<FlatList<Conversation>>(null);
  // Chats | Calls | Services (the bots), as in WhatsApp. The call history loads with the list, for the badge.
  const [tab, setTab] = useState<Tab>('chats');
  const history = useCallHistory(messenger);
  const {markSeen, missed} = history;
  // "Waiting for me": approval cards waiting for me, with their count. Shown to people who get buttons on
  // cards (and whenever something waits), once the panel offers it.
  const pending = usePending();
  const showPending = pending.supported && (pending.approver || pending.items.length > 0);
  const botsUnread = servicesUnread(serviceChats(messenger.convs.values(), messenger.state.bots));
  const tabCount = (key: Tab) => (key === 'calls' ? missed : key === 'services' ? botsUnread : 0);
  // Looking at the Calls tab clears its badge (and keeps it clear while it shows).
  useEffect(() => {
    if (tab === 'calls' && missed) markSeen();
  }, [tab, missed, markSeen]);

  // Fresh green dots: while the list shows and the app is in front, the direct chats'
  // last seen every minute (the dot means "seen in the last 70 seconds").
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const update = () => {
      const on = navigation.isFocused() && AppState.currentState === 'active';
      if (on && !timer) {
        messenger.refreshListPresence();
        timer = setInterval(() => messenger.refreshListPresence(), 60_000);
      } else if (!on && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
    update();
    const offFocus = navigation.addListener('focus', update);
    const offBlur = navigation.addListener('blur', update);
    const app = AppState.addEventListener('change', update);
    return () => {
      if (timer) clearInterval(timer);
      offFocus();
      offBlur();
      app.remove();
    };
  }, [messenger, navigation]);

  // Messages matching the search: the ones on this phone at once (also offline), then the
  // panel's search of every chat a moment after typing stops. Text, captions and file names.
  useEffect(() => {
    const query = q.trim();
    if (normalize(query).length < MIN_QUERY) {
      setSearching(false);
      setPhoneOnly(false);
      return setHits([]);
    }
    const hidden = (sender: string) => sender !== me && messenger.isBlocked(sender);
    const toHit = (conversationId: string, m: Message): Hit => ({
      id: m.id,
      conversationId,
      sender: m.sender,
      // The translation shown, when only it has the words.
      body: findRanges(m.body, query).length ? m.body : m.translation?.body || m.body,
      createdAt: m.createdAt,
      file: searchName(m) || null,
      match: messageMatch(m, query) || undefined,
    });
    const onPhone = () => {
      const found: Hit[] = [];
      for (const [conversationId, th] of messenger.threads)
        for (const m of localHits(th.list, query, x => hidden(x.sender)))
          found.push(toHit(conversationId, m));
      return found.sort(newestFirst).slice(0, 40);
    };
    // Three sources, once each: what is in memory, what the panel found (its version wins
    // over the saved one), and what is saved on the phone (read from disk, so it also covers
    // chats and history not loaded).
    const mine = onPhone();
    let remote: Hit[] = [];
    let saved: Hit[] = [];
    const show = () =>
      setHits(mergeHits(mergeHits(mine, remote), saved).slice(0, remote.length ? 60 : 40));
    setHits(mine);
    const online = messenger.state.connection === 'online';
    setPhoneOnly(!online);
    setSearching(online);
    let current = true;
    // The disk scan waits for typing to pause (each stale one stops at its next chunk).
    const scan = setTimeout(() => {
      messenger.searchSaved(query, undefined, () => !current).then(found => {
        if (!current) return;
        saved = found.filter(m => !hidden(m.sender)).map(m => toHit(m.conversationId, m));
        if (saved.length) show();
      });
    }, SCAN_WAIT);
    const stop = () => {
      current = false;
      clearTimeout(scan);
    };
    if (!online) return stop;
    const timer = setTimeout(() => {
      relay<{results: Hit[]}>('messages.search', {query})
        .then(({results}) => {
          if (!current) return;
          remote = results.filter(h => !hidden(h.sender));
          show();
        })
        .catch(() => current && setPhoneOnly(true))
        .finally(() => current && setSearching(false));
    }, 350);
    return () => {
      stop();
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  // Row actions, stable so rows don't redraw for a new function each time.
  const openChat = useCallback(
    (id: string) => navigation.navigate('Chat', {id}),
    [navigation],
  );
  // A colleague from the directory: their chat, started now if there is none yet.
  const opening = useRef(false);
  const openPerson = useCallback(
    async (user: string) => {
      if (opening.current) return;
      opening.current = true;
      try {
        navigation.navigate('Chat', {id: await messenger.openDirect(user)});
      } catch (e: any) {
        Alert.alert(t('app.name'), e.message);
      } finally {
        opening.current = false;
      }
    },
    [messenger, navigation],
  );
  // A row in the Calls tab: its chat (a direct one is opened again if the phone lost it).
  const openCallChat = useCallback(
    (conversationId: string, peer: string | null) => {
      if (messenger.convs.has(conversationId)) openChat(conversationId);
      else if (peer) openPerson(peer);
      else Alert.alert(t('app.name'), t('group.no.longer.member'));
    },
    [messenger, openChat, openPerson],
  );
  const openMenu = useCallback(
    (id: string) => {
      const c = messenger.convs.get(id);
      if (!c) return;
      // A short buzz confirms the hold (Android; iPhone gets it with the next App Store build).
      if (Platform.OS === 'android') Vibration.vibrate(15);
      setMenuFor(c);
    },
    [messenger],
  );
  const settingsOf = useCallback(
    (id: string, data: Record<string, unknown>) =>
      messenger
        .settings(id, data)
        .catch(e => Alert.alert(t('app.name'), e.message)),
    [messenger],
  );
  const toggleRead = useCallback(
    (id: string) => {
      const c = messenger.convs.get(id);
      if (!c) return;
      if (c.unread || c.markedUnread) messenger.markChatRead(id);
      else settingsOf(id, {unread: true});
    },
    [messenger, settingsOf],
  );
  const toggleArchive = useCallback(
    (id: string) => {
      const c = messenger.convs.get(id);
      if (c) settingsOf(id, {archived: !c.archived});
    },
    [messenger, settingsOf],
  );

  const agentId = messenger.state.agent?.conversationId;
  const chats = useMemo(() => {
    const query = q.trim().toLowerCase();
    return [...messenger.convs.values()]
      .filter(c =>
        query
          ? convTitle(c, messenger.people).toLowerCase().includes(query)
          : c.archived === archived && chatMatches(c, filter),
      )
      .sort(
        (a, b) =>
          // The CEO agent's chat stays at the top, like a pinned colleague.
          Number(b.id === agentId) - Number(a.id === agentId) ||
          Number(b.pinned) - Number(a.pinned) ||
          +new Date(b.last?.at || b.createdAt) -
            +new Date(a.last?.at || a.createdAt),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, q, archived, filter]);
  // Searching: colleagues from the directory with no chat yet, by name, job or department.
  const contacts = useMemo(() => {
    const query = q.trim().toLowerCase();
    if (!query) return [];
    const direct = new Set<string>();
    for (const c of messenger.convs.values())
      if (c.kind === 'direct' && c.peer) direct.add(c.peer);
    return [...messenger.people.values()]
      .filter(
        p =>
          p.user !== me &&
          p.user !== ASSISTANT &&
          !direct.has(p.user) &&
          `${p.name} ${p.department || ''} ${p.designation || ''}`
            .toLowerCase()
            .includes(query),
      )
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 50);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, q]);
  // The Archived row: how many archived chats are unread, as in WhatsApp.
  const archivedInfo = useMemo(() => {
    const all = [...messenger.convs.values()].filter(c => c.archived);
    return {
      count: all.length,
      unread: all.filter(c => c.unread || c.markedUnread).length,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);

  // The staff status pill (Lunch, Break, Prayer, Market, Collection out/in) in the top bar.
  const status = useStatusPill(messenger.state.ready);

  // Something in the call check is off (notifications, full-screen calls, background…): say so
  // and offer the page. callCheck.ts keeps it to two popups a day apart, since some phones
  // misreport a setting that is on. Asked once Messenger is ready and on coming back to the app;
  // only while this list is on screen and the app is in front (not over a permission dialog).
  useEffect(() => {
    if (!messenger.state.ready) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const ask = () => {
      if (navigation.isFocused?.() === false || AppState.currentState !== 'active') return;
      void askCallCheck((titles, keys) => {
        // Only the phone brand's background settings are left (batteryGuide.ts): their own
        // words, and the steps instead of the call check.
        const brand = keys.every(k => k === BRAND_KEY) ? thisPhone() : null;
        return new Promise<void>(resolve =>
          Alert.alert(
            brand ? t('bg.prompt.title') : t('cc.prompt.title'),
            brand
              ? t('bg.prompt.body', {brand: brand.label})
              : t('cc.prompt.body', {items: titles.join(', ')}),
            [
              {text: t('cc.prompt.later'), style: 'cancel', onPress: () => resolve()},
              {
                text: brand ? t('bg.prompt.open') : t('cc.prompt.open'),
                onPress: () => {
                  resolve();
                  navigation.navigate(brand ? 'BatteryGuide' : 'Diagnostics');
                },
              },
            ],
            {cancelable: true, onDismiss: () => resolve()},
          ),
        );
      });
    };
    const soon = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(ask, 6000);
    };
    soon();
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') soon();
    });
    return () => {
      if (timer) clearTimeout(timer);
      sub.remove();
    };
  }, [messenger.state.ready, navigation]);
  // The start-up time the panel shows (diagnostics.ts): the app started, and now its chats list is here
  // (the phone's saved copy, or the panel's when nothing was saved). Counted once per start.
  useEffect(() => {
    if (messenger.state.ready) markChatsList(messenger.convs.size);
  }, [messenger.state.ready, messenger]);
  const {ready, error} = messenger.state;
  if (!ready)
    return error ? (
      <SafeAreaView style={styles.center}>
        <Ionicons
          name="cloud-offline-outline"
          size={40}
          color={BRAND.muted}
        />
        <Text style={styles.error}>{error}</Text>
        <Text style={styles.error}>{t('chats.keeps.trying')}</Text>
        <Pressable style={styles.retry} onPress={() => messenger.start()}>
          <Text style={styles.retryText}>{t('try.again')}</Text>
        </Pressable>
      </SafeAreaView>
    ) : (
      // Nothing to show yet. Chats saved on the phone show as soon as their list is read (a
      // moment, no network); placeholder rows only when the phone has none saved (its first
      // start), until the server answers.
      <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
        <View style={styles.header}>
          {standalone && navigation.canGoBack() ? (
            <Pressable
              onPress={() => navigation.goBack()}
              style={styles.headerBtn}
              hitSlop={6}
              accessibilityLabel={t('back')}>
              <Ionicons name="arrow-back" size={23} color="#fff" style={mirror()} />
            </Pressable>
          ) : null}
          <Text style={[styles.heading, styles.flex]} numberOfLines={1}>
            {t('app.name')}
          </Text>
        </View>
        {messenger.state.savedChecked ? <ChatRowsSkeleton /> : <View style={styles.list} />}
      </SafeAreaView>
    );

  function convMenu(c: Conversation): SheetItem[] {
    const change = (data: Record<string, unknown>) =>
      messenger
        .settings(c.id, data)
        .catch(e => Alert.alert(t('app.name'), e.message));
    const until = (hours: number) =>
      hours === 0
        ? null
        : new Date(
            Date.now() + (hours < 0 ? 100 * 365 * 24 : hours) * 3_600_000,
          ).toISOString();
    const unreadNow = !!c.unread || !!c.markedUnread;
    return [
      {
        // As in WhatsApp: a reminder to come back to the chat. It changes nothing for
        // the others (their ticks stay blue); opening the chat clears it.
        label: unreadNow ? t('mark.read') : t('mark.unread'),
        icon: unreadNow ? 'checkmark-done-outline' : 'mail-unread-outline',
        onPress: () => toggleRead(c.id),
      },
      {
        label: c.pinned ? t('chat.unpin') : t('chat.pin'),
        icon: 'pin-outline',
        onPress: () => change({pinned: !c.pinned}),
      },
      ...(muted(c)
        ? [
            {
              label: t('unmute'),
              icon: 'notifications-outline',
              onPress: () => change({mutedUntil: until(0)}),
            } as SheetItem,
          ]
        : ([
            {
              label: t('mute.8h'),
              icon: 'notifications-off-outline',
              onPress: () => change({mutedUntil: until(8)}),
            },
            {
              label: t('mute.week'),
              icon: 'notifications-off-outline',
              onPress: () => change({mutedUntil: until(168)}),
            },
            {
              label: t('mute.always'),
              icon: 'notifications-off-outline',
              onPress: () => change({mutedUntil: until(-1)}),
            },
          ] as SheetItem[])),
      {
        label: c.archived ? t('chat.unarchive') : t('chat.archive'),
        icon: 'archive-outline',
        onPress: () => change({archived: !c.archived}),
      },
      {
        label: t('clear.messages'),
        icon: 'trash-outline',
        danger: true,
        onPress: () =>
          Alert.alert(t('clear.messages.q'), t('clear.messages.body'), [
            {text: t('cancel'), style: 'cancel'},
            {
              text: t('clear'),
              style: 'destructive',
              onPress: () => change({clear: true}),
            },
          ]),
      },
    ];
  }

  // Everything a row shows, as plain values: a row redraws only when one of its own
  // values changes, not on every typing, presence or read event in other chats.
  const rowOf = (c: Conversation): RowData => {
    const peer = c.peer ? personOf(messenger.people, c.peer) : undefined;
    const typingUsers = [...(messenger.typing.get(c.id)?.keys() || [])].filter(
      u => u !== me,
    );
    // Blocked: their chat says so, and their messages don't show or count.
    const blocked = c.kind === 'direct' && messenger.isBlocked(c.peer);
    const unread = blocked ? 0 : c.unread || 0;
    const draft =
      c.id !== messenger.state.active ? messenger.draftOf(c.id) : '';
    return {
      id: c.id,
      group: c.kind === 'group',
      title: convTitle(c, messenger.people),
      image: c.image || null,
      peer,
      online: c.kind === 'direct' && online(peer),
      when: c.last ? listTime(c.last.at) : '',
      text: blocked
        ? t('blocked')
        : !!c.last && c.last.sender !== me && messenger.isBlocked(c.last.sender)
        ? t('message.hidden')
        : preview(c, me, messenger.people),
      typing: typingText(typingUsers, messenger.people, c.kind === 'group'),
      draft: draft ? draft.replace(/\s+/g, ' ') : '',
      ticks: blocked ? null : lastTicks(c, me),
      quiet: muted(c),
      unread,
      // Marked unread by hand: a dot without a number.
      marked: !blocked && !unread && !!c.markedUnread,
      mentioned: !!c.mentioned && !!unread,
      pinned: !!c.pinned,
      archived: !!c.archived,
      liveCall: messenger.liveCalls.has(c.id),
    };
  };
  const renderChat = ({item: c}: {item: Conversation}) => (
    <ChatRow
      data={rowOf(c)}
      onOpen={openChat}
      onMenu={openMenu}
      onToggleRead={toggleRead}
      onArchive={toggleArchive}
    />
  );

  return (
    <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        {archived || (standalone && navigation.canGoBack()) ? (
          <Pressable
            onPress={() =>
              archived ? setArchived(false) : navigation.goBack()
            }
            style={styles.headerBtn}
            hitSlop={6}
            accessibilityLabel={t('back')}>
            <Ionicons name="arrow-back" size={23} color="#fff" style={mirror()} />
          </Pressable>
        ) : null}
        {/* Tapping the title goes back to the top of the list. */}
        <Pressable
          style={styles.flex}
          onPress={() =>
            tab === 'chats' &&
            list.current?.scrollToOffset({offset: 0, animated: true})
          }
          accessibilityRole="header"
          accessibilityHint={t('scrolls.top')}>
          <Text style={styles.heading} numberOfLines={1}>{archived ? t('archived') : t('app.name')}</Text>
        </Pressable>
        {!archived && showPending ? (
          <Pressable
            onPress={() => navigation.navigate('Pending')}
            style={styles.headerBtn}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={t('waiting.button', {n: pending.items.length})}>
            <Ionicons name="hourglass-outline" size={22} color="#fff" />
            {pending.items.length ? (
              <Text style={styles.pendingBadge}>{pending.items.length > 99 ? '99+' : pending.items.length}</Text>
            ) : null}
          </Pressable>
        ) : null}
        {!archived ? status.pill : null}
        {!archived ? (
          <Pressable
            onPress={() => setMoreMenu(true)}
            style={styles.headerBtn}
            hitSlop={6}
            accessibilityLabel={t('more.options')}>
            <Ionicons name="ellipsis-vertical" size={22} color="#fff" />
          </Pressable>
        ) : null}
      </View>
      {!archived ? (
        <View style={styles.tabs} accessibilityRole="tablist">
          {TABS.map(x => (
            <Pressable
              key={x.key}
              onPress={() => setTab(x.key)}
              style={[styles.tab, tab === x.key && styles.tabOn]}
              accessibilityRole="tab"
              accessibilityState={{selected: tab === x.key}}
              accessibilityLabel={
                x.key === 'calls' && missed
                  ? t('calls.missed.label', {n: missed})
                  : x.key === 'services' && botsUnread
                  ? t('services.unread', {n: botsUnread})
                  : t(x.label)
              }>
              <Text style={[styles.tabText, tab === x.key && styles.tabTextOn]}>
                {t(x.label)}
              </Text>
              {tabCount(x.key) ? (
                <Text style={styles.tabBadge}>{tabCount(x.key) > 99 ? '99+' : tabCount(x.key)}</Text>
              ) : null}
            </Pressable>
          ))}
        </View>
      ) : null}
      {!archived ? status.strip : null}
      <ConnectionBar messenger={messenger} />
      <NotificationsOffBar />
      <NowPlaying />
      {tab === 'calls' && !archived ? (
        <CallsList messenger={messenger} history={history} onOpen={openCallChat} />
      ) : tab === 'services' && !archived ? (
        <ServicesList messenger={messenger} onOpen={openChat} />
      ) : (
        <GestureHandlerRootView style={styles.list}>
          <View style={styles.search}>
            <Ionicons name="search" size={18} color={BRAND.muted} />
            <TextInput
              style={[styles.input, fieldAlign(q)]}
              value={q}
              onChangeText={setQ}
              placeholder={t('chats.search')}
              testID="chats-search"
              placeholderTextColor={BRAND.muted}
            />
            {q ? (
              <Pressable
                onPress={() => setQ('')}
                accessibilityLabel={t('clear.search')}>
                <Ionicons name="close-circle" size={18} color={BRAND.muted} />
              </Pressable>
            ) : null}
          </View>
          {!q ? (
            <View style={styles.chips} accessibilityRole="tablist">
              {FILTERS.map(f => (
                <Pressable
                  key={f.key}
                  onPress={() => setFilter(f.key)}
                  style={[styles.chip, filter === f.key && styles.chipOn]}
                  accessibilityRole="tab"
                  accessibilityState={{selected: filter === f.key}}>
                  <Text
                    style={[styles.chipText, filter === f.key && styles.chipTextOn]}>
                    {t(f.label)}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          <FlatList
            ref={list}
            data={chats}
            keyExtractor={c => c.id}
            renderItem={renderChat}
            extraData={version}
            keyboardShouldPersistTaps="handled"
            initialNumToRender={14}
            maxToRenderPerBatch={10}
            windowSize={9}
            removeClippedSubviews={Platform.OS === 'android'}
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={async () => {
                  setRefreshing(true);
                  // Never spin forever: a catch-up that hangs gives up after 10 s.
                  await Promise.race([
                    messenger.resync(),
                    new Promise(resolve => setTimeout(resolve, 10_000)),
                  ]);
                  setRefreshing(false);
                }}
              />
            }
            ListHeaderComponent={
              q && chats.length && (contacts.length || hits.length) ? (
                <Text style={styles.section}>{t('chats')}</Text>
              ) : !archived && !q && filter === 'all' && archivedInfo.count ? (
                <Pressable
                  style={styles.archivedRow}
                  onPress={() => setArchived(true)}
                  accessibilityLabel={t('archived.label', {n: archivedInfo.unread})}>
                  <Ionicons name="archive-outline" size={20} color={BRAND.sub} />
                  <Text style={styles.archivedText}>{t('archived')}</Text>
                  {archivedInfo.unread ? (
                    <Text style={[styles.when, {color: BRAND.accent, fontWeight: '700'}]}>
                      {archivedInfo.unread}
                    </Text>
                  ) : null}
                </Pressable>
              ) : null
            }
            ListFooterComponent={
              <>
                {contacts.length ? (
                  <View>
                    <Text style={styles.section}>{t('contacts')}</Text>
                    {contacts.map(p => (
                      <Pressable
                        key={p.user}
                        style={({pressed}) => [
                          styles.row,
                          pressed && {backgroundColor: BRAND.bg},
                        ]}
                        onPress={() => openPerson(p.user)}
                        accessibilityLabel={t('contact.label', {name: p.name})}>
                        <Avatar person={p} />
                        <View style={styles.body}>
                          <Text style={styles.name} numberOfLines={1}>
                            {p.name}
                          </Text>
                          <Text style={styles.preview} numberOfLines={1}>
                            {[p.designation, p.department].filter(Boolean).join(' · ')}
                          </Text>
                        </View>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
                {hits.length ? (
                  <View>
                    <Text style={styles.section}>{t('messages.title')}</Text>
                    {phoneOnly ? (
                      <Text style={styles.phoneOnly}>{t('search.phone.only')}</Text>
                    ) : null}
                    {hits.map(h => {
                      const c = messenger.convs.get(h.conversationId);
                      const byName = h.match === 'file' || (!h.body && !!h.file);
                      return (
                        <Pressable
                          key={h.id}
                          style={styles.hit}
                          onPress={() =>
                            navigation.navigate('Chat', {
                              id: h.conversationId,
                              focus: h.id,
                            })
                          }>
                          <Text style={styles.hitWho} numberOfLines={1}>
                            {c ? convTitle(c, messenger.people) : ''} ·{' '}
                            {h.sender === me
                              ? t('you')
                              : personOf(messenger.people, h.sender).name}
                          </Text>
                          <Text style={styles.preview} numberOfLines={2}>
                            {byName ? (
                              <>
                                {'📎 '}
                                <Highlight text={h.file || ''} match={q.trim()} />
                              </>
                            ) : (
                              <Highlight text={snippet(h.body, q.trim())} match={q.trim()} />
                            )}
                          </Text>
                          <Text style={styles.when}>
                            {dayLabel(h.createdAt)} {time(h.createdAt)}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : null}
                {searching ? (
                  <View style={styles.searching}>
                    <ActivityIndicator size="small" color={BRAND.muted} />
                    <Text style={styles.when}>{t('searching.messages')}</Text>
                  </View>
                ) : null}
              </>
            }
            ListEmptyComponent={
              searching || hits.length || contacts.length ? null : q ? (
                <Text style={styles.empty}>{t('search.nothing')}</Text>
              ) : archived ? (
                <Text style={styles.empty}>{t('no.archived')}</Text>
              ) : filter !== 'all' ? (
                <Text style={styles.empty}>
                  {filter === 'unread' ? t('no.unread') : t('no.groups')}
                </Text>
              ) : (
                <View style={styles.emptyBox}>
                  <Ionicons name="chatbubbles-outline" size={48} color={BRAND.muted} />
                  <Text style={styles.emptyTitle}>{t('no.chats')}</Text>
                  <Text style={styles.empty}>{t('no.chats.hint')}</Text>
                  <Pressable
                    style={styles.startButton}
                    onPress={() => setNewMenu(true)}>
                    <Text style={styles.startText}>{t('start.chat')}</Text>
                  </Pressable>
                </View>
              )
            }
          />
          {!archived ? (
            <Pressable
              style={styles.fab}
              onPress={() => setNewMenu(true)}
              accessibilityLabel={t('new.chat')}>
              <Ionicons name="chatbubble-ellipses" size={24} color="#fff" />
            </Pressable>
          ) : null}
        </GestureHandlerRootView>
      )}
      <Sheet
        visible={!!menuFor}
        onClose={() => setMenuFor(null)}
        items={menuFor ? convMenu(menuFor) : []}
      />
      <Sheet
        visible={moreMenu}
        onClose={() => setMoreMenu(false)}
        items={[
          {
            label: t('settings.title'),
            icon: 'settings-outline',
            onPress: () => navigation.navigate('Settings'),
          },
          {
            label: t('call.check'),
            icon: 'pulse-outline',
            onPress: () => navigation.navigate('Diagnostics'),
          },
          {
            label: t('language.title'),
            icon: 'language-outline',
            onPress: chooseLanguage,
          },
          {
            label: t('sign.out.messenger'),
            icon: 'log-out-outline',
            danger: true,
            onPress: () => confirmSignOut(messenger.pendingCount(), signOut),
          },
        ]}
      />
      <Sheet
        visible={newMenu}
        onClose={() => setNewMenu(false)}
        items={[
          {
            label: t('new.chat'),
            icon: 'person-add-outline',
            onPress: () => navigation.navigate('NewChat', {}),
          },
          ...(messenger.state.limits.canCreateGroups
            ? [
                {
                  label: t('new.group'),
                  icon: 'people-outline' as const,
                  onPress: () => navigation.navigate('NewChat', {group: true}),
                },
              ]
            : []),
          ...(messenger.state.limits.canBroadcast
            ? [
                {
                  label: t('broadcast.lists'),
                  icon: 'megaphone-outline' as const,
                  onPress: () => navigation.navigate('Broadcasts'),
                },
              ]
            : []),
        ]}
      />
      {status.overlay}
    </SafeAreaView>
  );
}

type Tab = 'chats' | 'calls' | 'services';
const TABS: {key: Tab; label: StringKey}[] = [
  {key: 'chats', label: 'chats'},
  {key: 'calls', label: 'calls'},
  {key: 'services', label: 'services'},
];
const FILTERS: {key: ChatFilter; label: StringKey}[] = [
  {key: 'all', label: 'filter.all'},
  {key: 'unread', label: 'filter.unread'},
  {key: 'groups', label: 'filter.groups'},
];

type RowData = {
  id: string;
  group: boolean;
  title: string;
  image: string | null;
  peer?: Person;
  online: boolean;
  when: string;
  text: string;
  typing: string;
  draft: string;
  ticks: ReturnType<typeof lastTicks>;
  quiet: boolean;
  unread: number;
  marked: boolean;
  mentioned: boolean;
  pinned: boolean;
  archived: boolean;
  liveCall: boolean;
};
type RowProps = {
  data: RowData;
  onOpen: (id: string) => void;
  onMenu: (id: string) => void;
  onToggleRead: (id: string) => void;
  onArchive: (id: string) => void;
};
const sameRow = (a: RowProps, b: RowProps) =>
  a.onOpen === b.onOpen &&
  a.onMenu === b.onMenu &&
  a.onToggleRead === b.onToggleRead &&
  a.onArchive === b.onArchive &&
  (Object.keys(a.data) as (keyof RowData)[]).every(
    k => a.data[k] === b.data[k],
  );

// How far a row slides to show its swipe action.
const SWIPE_WIDTH = 88;

// One chat in the list. Swipe from the start (right in English, left in Arabic): read /
// unread; the other way: archive. The swipe row itself is laid out left to right in Arabic too
// (its actions are placed by left and right), with the row and the actions inside it right to
// left.
const ChatRow = memo(function ChatRow({
  data: d,
  onOpen,
  onMenu,
  onToggleRead,
  onArchive,
}: RowProps) {
  const swipe = useRef<Swipeable>(null);
  const unreadNow = !!d.unread || d.marked;
  const act = (fn: (id: string) => void) => () => {
    swipe.current?.close();
    fn(d.id);
  };
  // The action under the row grows in as the row slides away (as in WhatsApp): its icon and
  // label start small and faint and are full size once the whole button shows.
  const grow = (dragX: Animated.AnimatedInterpolation<number>, side: 1 | -1) => {
    const range = side === 1 ? [0, SWIPE_WIDTH] : [-SWIPE_WIDTH, 0];
    return {
      opacity: dragX.interpolate({inputRange: range, outputRange: side === 1 ? [0.3, 1] : [1, 0.3], extrapolate: 'clamp'}),
      transform: [{scale: dragX.interpolate({inputRange: range, outputRange: side === 1 ? [0.6, 1] : [1, 0.6], extrapolate: 'clamp'})}],
    };
  };
  const readAction = (dragX: Animated.AnimatedInterpolation<number>, side: 1 | -1) => (
    <Pressable
      style={[styles.swipeAction, {backgroundColor: BRAND.accent}]}
      onPress={act(onToggleRead)}
      accessibilityLabel={unreadNow ? t('mark.read') : t('mark.unread')}>
      <Animated.View style={[styles.swipeInner, grow(dragX, side)]}>
        <Ionicons
          name={unreadNow ? 'checkmark-done' : 'mail-unread'}
          size={22}
          color="#fff"
        />
        <Text style={styles.swipeText} numberOfLines={1}>
          {unreadNow ? t('swipe.read') : t('swipe.unread')}
        </Text>
      </Animated.View>
    </Pressable>
  );
  const archiveAction = (dragX: Animated.AnimatedInterpolation<number>, side: 1 | -1) => (
    <Pressable
      style={[styles.swipeAction, {backgroundColor: BRAND.sub}]}
      onPress={act(onArchive)}
      accessibilityLabel={d.archived ? t('swipe.unarchive') : t('swipe.archive')}>
      <Animated.View style={[styles.swipeInner, grow(dragX, side)]}>
        <Ionicons
          name={d.archived ? 'arrow-undo' : 'archive'}
          size={22}
          color="#fff"
          style={d.archived ? mirror() : undefined}
        />
        <Text style={styles.swipeText} numberOfLines={1}>
          {d.archived ? t('swipe.unarchive') : t('swipe.archive')}
        </Text>
      </Animated.View>
    </Pressable>
  );
  const rtl = isRTL();
  return (
    <Swipeable
      ref={swipe}
      friction={2}
      overshootLeft={false}
      overshootRight={false}
      leftThreshold={SWIPE_WIDTH / 2}
      rightThreshold={SWIPE_WIDTH / 2}
      containerStyle={rtl ? styles.ltr : undefined}
      childrenContainerStyle={rtl ? styles.rtl : undefined}
      renderLeftActions={(_progress, dragX) =>
        rtl ? archiveAction(dragX, 1) : readAction(dragX, 1)
      }
      renderRightActions={(_progress, dragX) =>
        rtl ? readAction(dragX, -1) : archiveAction(dragX, -1)
      }>
      {/* Solid white (styles.row): the swipe action lies under the row and must not show through it. */}
      <Pressable
        accessibilityLabel={t('chat.label', {title: d.title})}
        style={({pressed}) => [
          styles.row,
          pressed && {backgroundColor: BRAND.bg},
        ]}
        onPress={() => onOpen(d.id)}
        onLongPress={() => onMenu(d.id)}
        delayLongPress={350}
        testID="chat-row">
        <View>
          <Avatar person={d.peer} group={d.group} groupId={d.id} image={d.image} />
          {d.online ? <View style={styles.dot} /> : null}
        </View>
        <View style={styles.body}>
          <View style={styles.line}>
            <Text style={styles.name} numberOfLines={1}>
              {d.title}
            </Text>
            <Text
              style={[
                styles.when,
                (d.unread || d.marked) && !d.quiet ? {color: BRAND.accent} : null,
              ]}>
              {d.when}
            </Text>
          </View>
          <View style={styles.line}>
            {!d.typing && !d.draft && d.ticks ? (
              <Ionicons
                name={d.ticks === 'sent' ? 'checkmark' : 'checkmark-done'}
                size={16}
                color={d.ticks === 'read' ? BRAND.read : BRAND.muted}
                accessibilityLabel={t(`ticks.${d.ticks}`)}
              />
            ) : null}
            <Text
              style={[styles.preview, !!d.typing && {color: BRAND.accent}]}
              numberOfLines={1}>
              {d.typing ? (
                d.typing
              ) : d.draft ? (
                <>
                  <Text style={styles.draft}>{t('draft.prefix')}</Text>
                  {emojify(d.draft, 14)}
                </>
              ) : (
                emojify(d.text, 14)
              )}
            </Text>
            {d.liveCall ? <Ionicons name="call" size={14} color="#16a34a" /> : null}
            {d.quiet ? (
              <Ionicons name="notifications-off" size={14} color={BRAND.muted} />
            ) : null}
            {d.pinned ? <Ionicons name="pin" size={14} color={BRAND.muted} /> : null}
            {d.mentioned ? (
              <Text style={styles.mentionBadge} accessibilityLabel={t('mentioned.you')}>
                @
              </Text>
            ) : null}
            {d.unread ? (
              <Text style={[styles.badge, d.quiet && {backgroundColor: BRAND.muted}]}>
                {d.unread > 99 ? '99+' : d.unread}
              </Text>
            ) : d.marked ? (
              <View
                style={[styles.markedDot, d.quiet && {backgroundColor: BRAND.muted}]}
                accessibilityLabel={t('marked.unread')}
              />
            ) : null}
          </View>
        </View>
      </Pressable>
    </Swipeable>
  );
},
sameRow);

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: BRAND.navy},
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    padding: 24,
    backgroundColor: BRAND.bg,
  },
  error: {color: BRAND.sub, textAlign: 'center'},
  retry: {
    backgroundColor: BRAND.navy,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 8,
  },
  retryText: {color: '#fff', fontWeight: '600'},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  flex: {flex: 1},
  draft: {color: BRAND.danger, fontWeight: '600'},
  headerBtn: {padding: 10},
  pendingBadge: {
    position: 'absolute',
    top: 2,
    end: 0,
    minWidth: 18,
    textAlign: 'center',
    backgroundColor: BRAND.danger,
    color: '#fff',
    fontSize: 11,
    fontWeight: '700',
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 9,
    overflow: 'hidden',
  },
  tabs: {flexDirection: 'row'},
  tab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderBottomWidth: 3,
    borderBottomColor: 'transparent',
  },
  tabOn: {borderBottomColor: '#fff'},
  tabText: {color: 'rgba(255,255,255,0.65)', fontSize: 15, fontWeight: '700'},
  tabTextOn: {color: '#fff'},
  tabBadge: {
    minWidth: 18,
    textAlign: 'center',
    backgroundColor: '#fff',
    color: BRAND.navy,
    fontSize: 11.5,
    fontWeight: '700',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 9,
    overflow: 'hidden',
  },
  chips: {flexDirection: 'row', gap: 8, paddingHorizontal: 12, paddingBottom: 6},
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: BRAND.bg,
  },
  chipOn: {backgroundColor: BRAND.accent},
  chipText: {fontSize: 13.5, fontWeight: '600', color: BRAND.sub},
  chipTextOn: {color: '#fff'},
  searching: {flexDirection: 'row', alignItems: 'center', gap: 8, padding: 16},
  phoneOnly: {color: BRAND.muted, fontSize: 12.5, paddingHorizontal: 16, paddingBottom: 4},
  emptyBox: {alignItems: 'center', gap: 6, paddingTop: 60, paddingHorizontal: 30},
  emptyTitle: {fontSize: 17, fontWeight: '700', color: BRAND.text},
  startButton: {
    marginTop: 10,
    backgroundColor: BRAND.accent,
    paddingHorizontal: 22,
    paddingVertical: 11,
    borderRadius: 22,
  },
  startText: {color: '#fff', fontWeight: '700', fontSize: 15},
  ltr: {direction: 'ltr'},
  rtl: {direction: 'rtl'},
  swipeAction: {width: SWIPE_WIDTH, alignItems: 'center', justifyContent: 'center'},
  swipeInner: {alignItems: 'center', justifyContent: 'center', gap: 4},
  swipeText: {color: '#fff', fontSize: 12.5, fontWeight: '600'},
  heading: {color: '#fff', fontSize: 21, fontWeight: '700'},
  list: {flex: 1, backgroundColor: '#fff'},
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    margin: 10,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: BRAND.bg,
  },
  input: {flex: 1, paddingVertical: 10, fontSize: 15, color: BRAND.text},
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: '#fff',
  },
  dot: {
    position: 'absolute',
    end: 1,
    bottom: 1,
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#22c55e',
    borderWidth: 2,
    borderColor: '#fff',
  },
  body: {
    flex: 1,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: BRAND.line,
    paddingBottom: 10,
    gap: 3,
  },
  line: {flexDirection: 'row', alignItems: 'center', gap: 6},
  name: {flex: 1, fontSize: 16.5, fontWeight: '600', color: BRAND.text},
  when: {fontSize: 12, color: BRAND.muted},
  preview: {flex: 1, fontSize: 14, color: BRAND.sub},
  mentionBadge: {
    minWidth: 20,
    textAlign: 'center',
    backgroundColor: BRAND.accent,
    color: '#fff',
    fontSize: 12,
    fontWeight: '700',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 10,
    overflow: 'hidden',
  },
  badge: {
    minWidth: 20,
    textAlign: 'center',
    backgroundColor: BRAND.accent,
    color: '#fff',
    fontSize: 12,
    fontWeight: '700',
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 10,
    overflow: 'hidden',
  },
  markedDot: {
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: BRAND.accent,
  },
  archivedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 26,
    paddingVertical: 12,
  },
  archivedText: {flex: 1, fontSize: 15.5, color: BRAND.text, fontWeight: '600'},
  section: {
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 4,
    color: BRAND.accent,
    fontWeight: '700',
  },
  hit: {
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: BRAND.line,
    gap: 2,
  },
  hitWho: {fontWeight: '600', color: BRAND.text},
  empty: {
    textAlign: 'center',
    color: BRAND.muted,
    marginTop: 40,
    paddingHorizontal: 30,
  },
  fab: {
    position: 'absolute',
    end: 18,
    bottom: 20,
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: BRAND.accent,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 4,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 4,
  },
});
