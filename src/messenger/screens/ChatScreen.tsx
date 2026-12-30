import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  type AlertButton,
  BackHandler,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  ToastAndroid,
  Vibration,
  View,
} from 'react-native';
import {
  SafeAreaProvider,
  SafeAreaView,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';
import {GestureHandlerRootView} from 'react-native-gesture-handler';
import {Ionicons, MaterialCommunityIcons} from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import type {StackScreenProps} from '@react-navigation/stack';
import {relay} from '../api';
import {ASSISTANT, BRAND} from '../config';
import {commandsForChat, FALLBACK_COMMANDS} from '../assistantCommands';
import {convTitle, dayLabel, lastSeen, personOf, shortName, time} from '../format';
import {useMessenger} from '../store';
import {dirStyle, fieldAlign, joinNames, mirror, t} from '../i18n';
import {useCalls} from '../calls';
import type {MessengerStack} from '../navigation';
import type {Message, MessageLocation} from '../types';
import {captionOf} from '../photo/files';
import {canForwardToWhatsApp, forwardToWhatsApp} from '../whatsapp';
import {Avatar} from '../components/Avatar';
import {Bubble} from '../components/Bubble';
import {ChatSearchBar} from '../components/ChatSearchBar';
import {useChatSearch} from '../chatSearch';
import {
  Composer,
  type ComposerHandle,
  type PickedFile,
} from '../components/Composer';
import {MediaViewer} from '../components/MediaViewer';
import {Picker, type Target} from '../components/Picker';
import {Sheet, type SheetItem} from '../components/Sheet';
import {receivedId, type Sticker} from '../stickers/library';
import {ConnectionBar} from '../components/ConnectionBar';
import {NowPlaying} from '../components/NowPlaying';
import {useNotesOnScreen} from '../voice';
import {ReportModal, type ReportTarget} from '../components/ReportModal';
import {ReactionsSheet} from '../components/ReactionsSheet';
import {SelectTextSheet} from '../components/SelectTextSheet';
import {EmojiPicker} from '../components/EmojiPicker';
import {useToast} from '../components/Toast';
import {ActionBar} from '../components/ActionBar';
import {RequestsBar} from '../components/RequestsBar';
import {NewTicketSheet, TicketsSheet} from '../components/TicketSheets';
import {NewStatementSheet, StatementsSheet} from '../components/StatementSheets';
import {FormsSheet, NewFormSheet} from '../components/DmFormSheets';
import {GeneralRequestSheet} from '../components/GeneralRequestSheet';
import {TapLogs} from '../components/TapLogs';
import {BiometricLogs} from '../components/BiometricLogs';
import {BubblesSkeleton} from '../components/Skeleton';
import {
  canDeleteForEveryone,
  canEdit,
  chronological,
  copyText,
  forwardable,
  hasText,
  selectable,
  selectionKey,
  unsent,
} from '../selection';
import {emojify} from '../components/Emoji';
import ChatPattern from '../components/ChatPattern';

type Row = {
  key: string;
  day?: string;
  m?: Message;
  first?: boolean;
  unread?: number;
  progress?: number; // my file uploading: how much is done
};
type ScrollWish = {index: number; viewPosition: number; animated: boolean; tries: number};

// The first message that was unread when the chat opened: the first one from someone else
// after the read position, or (without one) the last `unread` of theirs.
function firstUnread(list: Message[], me: string, unread: number, readAt: string | null) {
  const theirs = list.filter(
    x => x.sender !== me && x.kind !== 'system' && !x.deleted && !x.pending,
  );
  if (readAt) {
    const at = +new Date(readAt);
    return theirs.find(x => +new Date(x.createdAt) > at)?.id || null;
  }
  return theirs[Math.max(0, theirs.length - unread)]?.id || null;
}
const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
// Nothing selected: one empty set and list, so "nothing" never looks like a change.
const NONE: ReadonlySet<string> = new Set();
const NO_MESSAGES: Message[] = [];

export function ChatScreen({
  route,
  navigation,
}: StackScreenProps<MessengerStack, 'Chat'>) {
  const {id, focus} = route.params;
  const {messenger} = useMessenger();
  const calls = useCalls();
  const me = messenger.me;
  const c = messenger.convs.get(id);
  const th = messenger.thread(id);
  const limits = messenger.state.limits;
  const list = useRef<FlatList<Row>>(null);
  // The "now playing" bar shows when the playing voice note is scrolled out of sight.
  const notesOnScreen = useNotesOnScreen<Row>(r => r.m?.id);
  const composer = useRef<ComposerHandle>(null);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  // The message whose edit failed to save: sending the same text again retries it.
  const editRetry = useRef<string | null>(null);
  // Messages selected by holding one (their selectionKey), as in WhatsApp; the bar at the top
  // acts on them. The reaction strip shows for the message held, until the selection changes.
  const [chosen, setChosen] = useState<ReadonlySet<string>>(NONE);
  const [strip, setStrip] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  // The message text open to pick a part of (⋮ › Select text).
  const [picking, setPicking] = useState<string | null>(null);
  // Group action buttons: the admin logs.
  const [tapLogsOpen, setTapLogsOpen] = useState(false);
  const [biometricOpen, setBiometricOpen] = useState(false);
  const [requestOpen, setRequestOpen] = useState(false);
  // The General requests bot's own chat: New request and Request history float under the header.
  const requestsConfig = messenger.state.generalRequests;
  const requests = !!requestsConfig && requestsConfig.conversationId === id && !c?.left;
  // The IT support bot's own chat: New ticket and My tickets.
  const ticketsConfig = messenger.state.itTickets;
  const tickets = !!ticketsConfig && ticketsConfig.conversationId === id && !c?.left;
  const [ticketSheet, setTicketSheet] = useState<'new' | 'list' | null>(null);
  const soaChat = !!messenger.state.statements && messenger.state.statements.conversationId === id && !c?.left;
  const [soaSheet, setSoaSheet] = useState<'new' | 'list' | null>(null);
  const formsChat = !!messenger.state.dmForms && messenger.state.dmForms.conversationId === id && !c?.left;
  const [formSheet, setFormSheet] = useState<'new' | 'list' | null>(null);
  const clearSelection = useCallback(() => {
    setChosen(NONE);
    setStrip(false);
    setMoreOpen(false);
  }, []);
  // A sticker tapped in the chat: its Add to favourites sheet.
  const [stickerFor, setStickerFor] = useState<Message | null>(null);
  // Who reacted to a message, and the full emoji list for reacting with any emoji.
  const [reactionsFor, setReactionsFor] = useState<Message | null>(null);
  const [emojiFor, setEmojiFor] = useState<Message | null>(null);
  // Swiping a message right: the same as Reply in its menu, with the keyboard up.
  const startReply = useCallback((m: Message) => {
    setEditing(null);
    setReplyTo(m);
    composer.current?.focus();
  }, []);
  const [viewing, setViewing] = useState<Message | null>(null);
  const [forwarding, setForwarding] = useState<Message[] | null>(null);
  const forwardOne = useCallback((m: Message) => setForwarding([m]), []);
  const [reporting, setReporting] = useState<ReportTarget | null>(null);
  const [info, setInfo] = useState<{m: Message; members: any[]} | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const pendingJump = useRef<string | null>(null);
  const [pinIndex, setPinIndex] = useState(0);
  // The people a message here can @mention: the group's members besides me.
  const [memberIds, setMemberIds] = useState<string[]>([]);
  useEffect(() => {
    if (c?.kind !== 'group' || c.left) return setMemberIds([]);
    let current = true;
    messenger
      .membersOf(id)
      .then(list => current && setMemberIds(list))
      .catch(() => {});
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, c?.kind, c?.left, c?.memberCount]);
  const mentionable = memberIds
    .filter(u => u !== me)
    .map(u => personOf(messenger.people, u));
  const insets = useSafeAreaInsets();
  // What was unread when the chat opened. "N unread messages" stays above the first of them
  // until the chat is closed, and the chat opens there, as in WhatsApp (not when it opens
  // at a message: a search hit, a notification). Taken before opening marks the chat read.
  const opened = useRef({
    id: '',
    known: false,
    unread: 0,
    readAt: null as string | null,
    from: undefined as string | null | undefined, // the first unread message, once known
    fetching: false, // its part of the history is being loaded
    placed: false, // the chat was scrolled to it
  });
  if (opened.current.id !== id || (!opened.current.known && c))
    opened.current = {
      id,
      known: !!c,
      unread: c?.unread || 0,
      readAt: c?.readAt || null,
      from: undefined,
      fetching: false,
      placed: !!focus,
    };
  const known = !!c;
  // A chat this phone doesn't have (a notification for a group I was removed from, an old
  // link): asked for once the app is ready, again when the connection comes back.
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (known || !messenger.state.ready) return;
    let current = true;
    messenger
      .fetchConversation(id)
      .then(result => current && setGone(result === 'gone'));
    return () => {
      current = false;
    };
  }, [id, known, messenger, messenger.state.ready, messenger.state.connection]);

  useEffect(() => {
    if (!known) return;
    messenger.setActive(id);
    if (focus) jumpTo(focus);
    else if (!th.loaded || th.stale) messenger.loadMessages(id);
    return () => messenger.leave(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, focus, known]);
  // Back to this chat from one opened on top of it: it is the open chat again.
  const atBottomRef = useRef(true);
  useEffect(
    () =>
      navigation.addListener('focus', () => {
        if (messenger.state.active === id || !messenger.convs.has(id)) return;
        messenger.setActive(id);
        messenger.setNearBottom(atBottomRef.current);
      }),
    [navigation, messenger, id],
  );
  // A voice note being recorded is never sent by leaving the chat: it stops and is kept as
  // the chat's draft, to listen to and send (or delete) on coming back.
  useEffect(
    () =>
      navigation.addListener('beforeRemove', () => {
        if (composer.current?.recording()) composer.current.leave();
      }),
    [navigation],
  );
  useEffect(() => {
    if (c?.kind !== 'direct' || !c.peer || c.peer === ASSISTANT) return;
    messenger.refreshPresence([c.peer]);
    const timer = setInterval(() => messenger.refreshPresence([c.peer!]), 60_000);
    return () => clearInterval(timer);
  }, [c?.kind, c?.peer, messenger]);

  // The first unread message isn't in what's loaded (more than a page came): load the
  // history from it on, and a page before it.
  const settledStart = th.list.find(m => !m.pending && !m.failed);
  const unreadLoaded =
    !opened.current.readAt ||
    !th.more ||
    (!!settledStart &&
      +new Date(settledStart.createdAt) <= +new Date(opened.current.readAt));
  useEffect(() => {
    const o = opened.current;
    if (o.placed || o.from !== undefined || o.fetching || !o.unread || !o.readAt) return;
    if (!th.loaded || th.stale || th.loading || unreadLoaded) return;
    o.fetching = true;
    messenger.loadUnread(id, o.readAt);
  }, [th.loaded, th.stale, th.loading, unreadLoaded, messenger, id]);

  // Oldest first with a day label before each day, then reversed for the inverted list.
  // Rebuilt only when the thread's list changes (the store replaces it on every change), not
  // for typing or upload progress.
  const blockedCount = messenger.blockedCount();
  const rows = useMemo(() => {
    const out: Row[] = [];
    let day = '';
    let prev: Message | undefined;
    const o = opened.current;
    if (
      o.from === undefined &&
      o.unread &&
      th.loaded &&
      !th.stale &&
      !th.loading &&
      (unreadLoaded || o.fetching)
    )
      o.from = firstUnread(th.list, me, o.unread, o.readAt);
    for (const m of th.list) {
      // Messages from people I blocked are hidden.
      if (m.sender !== me && messenger.isBlocked(m.sender)) continue;
      const d = new Date(m.createdAt).toDateString();
      if (d !== day) {
        day = d;
        out.push({key: 'day' + d, day: dayLabel(m.createdAt)});
        prev = undefined;
      }
      const first =
        !prev ||
        prev.sender !== m.sender ||
        prev.kind === 'system' ||
        +new Date(m.createdAt) - +new Date(prev.createdAt) > 5 * 60_000;
      if (m.id === o.from) {
        out.push({key: 'unread', unread: o.unread});
        prev = undefined;
      }
      out.push({
        key: m.clientId && m.sender === me ? 'c' + m.clientId : m.id,
        m,
        first,
      });
      prev = m;
    }
    return out.reverse();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [th.list, th.loaded, th.stale, th.loading, unreadLoaded, id, me, blockedCount]);
  // Upload progress goes only to the bubble uploading: the other rows stay the same objects,
  // so the list leaves them alone.
  const progressKey = [...messenger.progress]
    .map(([clientId, done]) => `${clientId}:${done}`)
    .join();
  const data = useMemo(
    () =>
      messenger.progress.size
        ? rows.map(r => {
            const done =
              r.m?.clientId && r.m.sender === me
                ? messenger.progress.get(r.m.clientId)
                : undefined;
            return done === undefined ? r : {...r, progress: done};
          })
        : rows,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, progressKey],
  );

  // The selected messages as they are now, oldest first. One deleted or gone (sync, another
  // device), or hidden by blocking its sender, leaves the selection; with none left,
  // selecting ends.
  const selectedMsgs = useMemo(
    () =>
      chosen.size
        ? th.list.filter(
            m =>
              chosen.has(selectionKey(m, me)) &&
              selectable(m) &&
              (m.sender === me || !messenger.isBlocked(m.sender)),
          )
        : NO_MESSAGES,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [th.list, chosen, me, blockedCount],
  );
  const selecting = selectedMsgs.length > 0;
  useEffect(() => {
    if (selectedMsgs.length !== chosen.size)
      setChosen(
        selectedMsgs.length
          ? new Set(selectedMsgs.map(m => selectionKey(m, me)))
          : NONE,
      );
  }, [selectedMsgs, chosen, me]);
  // Another chat, or leaving this one: nothing stays selected.
  useEffect(clearSelection, [id, clearSelection]);
  useEffect(
    () => navigation.addListener('blur', clearSelection),
    [navigation, clearSelection],
  );
  // Android's Back ends selecting first, as in WhatsApp.
  useEffect(() => {
    if (!selecting) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      clearSelection();
      return true;
    });
    return () => sub.remove();
  }, [selecting, clearSelection]);

  // Rows have different heights, so the list can't know where a row it hasn't drawn yet is.
  // A scroll to one goes near it first (by the average row height), then tries again once
  // the rows there are drawn.
  const scrollWish = useRef<ScrollWish | null>(null);
  const listLaidOut = useRef(false);
  const scrollTo = useCallback(
    (index: number, viewPosition: number, animated: boolean) => {
      scrollWish.current = {index, viewPosition, animated, tries: 0};
      list.current?.scrollToIndex({index, viewPosition, animated});
    },
    [],
  );
  const onScrollToIndexFailed = useCallback(
    (e: {index: number; averageItemLength: number}) => {
      const wish = scrollWish.current;
      if (!wish || wish.index !== e.index || wish.tries++ >= 6) return;
      list.current?.scrollToOffset({
        offset: e.averageItemLength * e.index,
        animated: false,
      });
      setTimeout(
        () =>
          list.current?.scrollToIndex({
            index: wish.index,
            viewPosition: wish.viewPosition,
            animated: wish.animated,
          }),
        120,
      );
    },
    [],
  );
  // Opening with unread messages: the "N unread messages" line goes near the top of the
  // screen, the last line of what was read just above it. When everything unread fits on
  // the screen, the chat stays at the bottom (the scroll can't go below 0).
  const placeUnread = useCallback(() => {
    const o = opened.current;
    if (o.placed || !o.from || !listLaidOut.current) return;
    const index = rows.findIndex(r => r.key === 'unread');
    if (index < 0) return;
    o.placed = true;
    setTimeout(() => scrollTo(index, 0.9, false), 0);
  }, [rows, scrollTo]);
  useEffect(placeUnread, [placeUnread]);

  useEffect(() => {
    const target = pendingJump.current;
    if (!target) return;
    const index = rows.findIndex(r => r.m?.id === target);
    if (index < 0) return;
    pendingJump.current = null;
    setTimeout(() => scrollTo(index, 0.5, true), 60);
  }, [rows, scrollTo]);

  const jumpTo = useCallback(
    async (messageId: string, at?: string) => {
      setHighlight(messageId);
      setTimeout(() => setHighlight(h => (h === messageId ? null : h)), 2200);
      const index = rows.findIndex(r => r.m?.id === messageId);
      if (index >= 0) return scrollTo(index, 0.5, true);
      pendingJump.current = messageId;
      if (!(await messenger.loadMessages(id, {around: messageId, ...(at ? {at} : {})}))) {
        pendingJump.current = null;
        Alert.alert(t('app.name'), t('message.unavailable'));
      }
    },
    [rows, messenger, id, scrollTo],
  );
  // Searching this chat: the header becomes the search bar; matches are marked in their bubbles.
  const search = useChatSearch({messenger, id, list: th.list, loading: th.loading, jumpTo});

  // Bubbles get callbacks that never change: they call the latest handlers through a ref.
  // With the names and the chat fields they show also kept the same, a bubble redraws only
  // when its own message, grouping, highlight or upload progress changes.
  const handlers = useRef({jumpTo, retry, callBack, translate, vote, select});
  handlers.current = {jumpTo, retry, callBack, translate, vote, select};
  const bubbleActions = useMemo(
    () => ({
      onSelect: (m: Message) => handlers.current.select(m),
      onQuote: (messageId: string) => handlers.current.jumpTo(messageId),
      onRetry: (m: Message) => handlers.current.retry(m),
      onCallBack: (video: boolean) => handlers.current.callBack(video),
      onOriginal: (m: Message) => handlers.current.translate(m, null),
      onVote: (m: Message, options: number[]) => handlers.current.vote(m, options),
    }),
    [],
  );
  const peopleVersion = messenger.peopleVersion();
  const people = useMemo(
    () => new Map(messenger.people),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [messenger, peopleVersion],
  );
  const conv = useMemo(
    () => (c ? {...c} : null),
    // The chat's fields a bubble shows: group or direct, its size (voice note "played by"),
    // and the read and delivered ticks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [c?.id, c?.kind, c?.memberCount, c?.othersReadAt, c?.othersDeliveredAt, c?.role, c?.left],
  );
  const travelApprover = !!limits.travelApprover;
  // Voting and swiping to reply both need membership.
  const canVote = !c?.left;
  const renderItem = useCallback(
    ({item}: {item: Row}) =>
      item.day ? (
        <View style={styles.dayWrap}>
          <Text style={styles.day}>{item.day}</Text>
        </View>
      ) : item.unread ? (
        <View style={styles.unreadWrap}>
          <Text style={styles.unreadText}>{t('unread.messages', {n: item.unread})}</Text>
        </View>
      ) : (
        <Bubble
          m={item.m!}
          me={me}
          conv={conv!}
          people={people}
          first={!!item.first}
          highlight={highlight === item.m!.id}
          onSelect={bubbleActions.onSelect}
          selecting={selecting}
          selected={selecting && chosen.has(selectionKey(item.m!, me))}
          onView={setViewing}
          onQuote={bubbleActions.onQuote}
          onRetry={bubbleActions.onRetry}
          onCallBack={bubbleActions.onCallBack}
          onOriginal={bubbleActions.onOriginal}
          travelApprover={travelApprover}
          canVote={canVote}
          onVote={bubbleActions.onVote}
          onSticker={setStickerFor}
          onReactions={setReactionsFor}
          onReply={canVote ? startReply : undefined}
          onForward={forwardOne}
          progress={item.progress}
          // Only the matching bubbles get the search, so typing doesn't redraw the others.
          match={search.matched.has(item.m!.id) ? search.query : undefined}
        />
      ),
    [
      me,
      conv,
      people,
      highlight,
      bubbleActions,
      travelApprover,
      canVote,
      startReply,
      forwardOne,
      selecting,
      chosen,
      search.matched,
      search.query,
    ],
  );

  if (!c)
    return (
      <SafeAreaView style={styles.center}>
        {gone ? (
          <>
            <Ionicons name="chatbubbles-outline" size={44} color={BRAND.muted} />
            <Text style={styles.goneText}>{t('chat.unavailable')}</Text>
          </>
        ) : (
          <ActivityIndicator color={BRAND.navy} />
        )}
        <Pressable
          style={styles.goneBack}
          onPress={() =>
            navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Chats')
          }
          accessibilityLabel={t('back')}>
          <Text style={styles.goneBackText}>{t('back')}</Text>
        </Pressable>
      </SafeAreaView>
    );

  const title = convTitle(c, messenger.people);
  const pinned5 = messenger.pins.get(id) || [];
  const typers = [...(messenger.typing.get(id)?.keys() || [])].filter(
    u => u !== me,
  );
  const peer = c.peer ? personOf(messenger.people, c.peer) : undefined;
  const status = typers.length
    ? c.kind === 'group'
      ? t('typing.list', {names: joinNames(typers.map(u => shortName(messenger.people, u)))})
      : t('typing')
    : c.kind === 'group'
    ? t('members', {n: c.memberCount})
    : c.peer === ASSISTANT && messenger.state.agent?.conversationId === c.id
    ? t('agent.status')
    : c.peer === ASSISTANT
    ? t('assistant.status')
    : peer
    ? lastSeen(peer)
    : '';
  const peerBlocked = c.kind === 'direct' && messenger.isBlocked(c.peer);
  const blocked = peerBlocked
    ? t('you.blocked', {name: title})
    : c.left
    ? t('no.longer.member')
    : c.onlyAdminsSend && c.role !== 'admin'
    ? t('only.admins.send')
    : undefined;
  // Not in your own notes chat or with the assistant, as on the ERP desk.
  const callable =
    limits.callsEnabled &&
    !blocked &&
    c.peer !== ASSISTANT &&
    (c.kind === 'group' || !!c.peer);
  // Wave: this person has an office extension (the panel's Wave phones page).
  const waveExt =
    callable && limits.waveEnabled && c.kind === 'direct' && c.peer
      ? limits.waveLinks?.[c.peer]
      : undefined;
  function waveCall() {
    if (!waveExt || !c?.peer) return;
    const peer = c.peer;
    Alert.alert(t('call.wave'), t('call.wave.q', {name: title, ext: waveExt}), [
      {text: t('cancel'), style: 'cancel'},
      {text: t('call'), onPress: () => calls.startWave(id, peer, waveExt)},
    ]);
  }
  const live = messenger.liveCalls.get(id);
  const inThisCall = calls.current?.call?.id === live?.id;
  const myState = live?.members.find(x => x.user === me)?.state;

  function retry(m: Message) {
    messenger
      .retryMessage(m)
      .catch(error => Alert.alert(t('app.name'), error.message));
  }
  function callBack(video: boolean) {
    if (callable) call(video);
  }
  function call(video: boolean) {
    const joining = !!live && !inThisCall;
    const name = title;
    const group = c?.kind === 'group';
    Alert.alert(
      video ? t('call.video') : t('call.voice'),
      joining
        ? t(video ? 'call.join.video.q' : 'call.join.voice.q', {name})
        : video
        ? t(group ? 'call.start.video.group.q' : 'call.start.video.q', {name})
        : t(group ? 'call.start.voice.group.q' : 'call.start.voice.q', {name}),
      [
        {text: t('cancel'), style: 'cancel'},
        {
          text: joining ? t('join') : video ? t('call.video') : t('call'),
          onPress: () =>
            joining ? calls.join(live!, video) : calls.start(id, video),
        },
      ],
    );
  }
  async function send(
    text: string,
    mention: {users: string[]; all: boolean} = {users: [], all: false},
  ) {
    try {
      if (editing) {
        const m = editing;
        setEditing(null);
        if (text === m.body && editRetry.current !== m.id) return;
        try {
          await messenger.edit(m, text, mention.users);
          editRetry.current = null;
        } catch (error) {
          // Not saved: the new text goes back into the box, still editing, to try again.
          editRetry.current = m.id;
          setReplyTo(null);
          setEditing({...m, body: text, mentions: mention.users});
          throw error;
        }
        return;
      }
      const reply = replyTo;
      setReplyTo(null);
      list.current?.scrollToOffset({offset: 0, animated: true});
      await messenger.send(id, text, reply, mention);
    } catch (error: any) {
      Alert.alert(t('app.name'), error.message);
    }
  }
  // A reply being written goes with the first file (photo, document or voice note), as in
  // WhatsApp. Each photo from the review carries its own caption; a caption given for the whole
  // batch goes with the first file (captionOf).
  function sendFiles(files: PickedFile[], voice: boolean, target: string, caption = '') {
    const reply = target === id ? replyTo : null;
    if (reply) setReplyTo(null);
    list.current?.scrollToOffset({offset: 0, animated: true});
    files.forEach((f, i) => {
      const own = captionOf(f, i, caption);
      messenger
        .sendFile(target, own.file, voice, i === 0 ? reply : null, own.caption)
        .catch(error => Alert.alert(t('app.name'), error.message));
    });
  }
  function sendLocation(location: MessageLocation) {
    const reply = replyTo;
    setReplyTo(null);
    list.current?.scrollToOffset({offset: 0, animated: true});
    messenger.sendLocation(id, location, reply);
  }
  function sendSticker(sticker: Sticker) {
    const reply = replyTo;
    setReplyTo(null);
    list.current?.scrollToOffset({offset: 0, animated: true});
    messenger
      .sendSticker(id, sticker, reply)
      .catch(error => Alert.alert(t('sticker'), error.message));
  }
  // Star a sticker someone sent (it is kept on this phone, in My stickers), or un-star it.
  function favouriteItem(m: Message): SheetItem | null {
    const f = m.file;
    if (!m.sticker || !f?.id || !f.url) return null;
    const sid = receivedId(f.id);
    const on = messenger.stickers.isFavourite(sid);
    return {
      label: on ? t('favourites.remove') : t('favourites.add'),
      icon: on ? 'star' : 'star-outline',
      onPress: async () => {
        try {
          if (on) return messenger.stickers.setFavourite(sid, false);
          await messenger.stickers.saveReceived(f.id!, f.url!);
          messenger.stickers.setFavourite(sid, true);
        } catch (error: any) {
          Alert.alert(t('sticker'), error.message);
        }
      },
    };
  }
  function sendPoll(poll: {question: string; options: string[]; multiple: boolean}) {
    list.current?.scrollToOffset({offset: 0, animated: true});
    messenger.sendPoll(id, poll);
  }
  function vote(m: Message, options: number[]) {
    messenger
      .vote(m, options)
      .catch(error => Alert.alert(t('poll'), error.message));
  }

  // ---------- selecting messages ----------
  // Holding a message selects it (with a short buzz on Android, and its reactions at the
  // top); then tapping or holding a message adds it or takes it out.
  function select(m: Message) {
    if (!selectable(m)) return;
    const key = selectionKey(m, me);
    if (!selecting) {
      if (Platform.OS === 'android') Vibration.vibrate(25);
      setChosen(new Set([key]));
      setStrip(true);
      return;
    }
    setStrip(false);
    setChosen(s => {
      const next = new Set(s);
      if (!next.delete(key)) next.add(key);
      return next.size ? next : NONE;
    });
  }
  const one = selectedMsgs.length === 1 ? selectedMsgs[0] : null;
  // Reply to one message on the server, in a chat I'm still in.
  const canReplySelected = !!one && !c.left && !unsent(one);
  const canCopySelected = selectedMsgs.some(hasText);
  // Messages still on their way can only be copied or deleted.
  const canForwardSelected = selecting && selectedMsgs.every(forwardable);
  function replySelected() {
    const m = one;
    clearSelection();
    if (m) startReply(m);
  }
  function copySelected() {
    const text = copyText(selectedMsgs, messenger.people);
    const many = selectedMsgs.length > 1;
    clearSelection();
    Clipboard.setStringAsync(text);
    if (Platform.OS === 'android')
      ToastAndroid.show(many ? t('messages.copied') : t('message.copied'), ToastAndroid.SHORT);
  }
  function forwardSelected() {
    const messages = chronological(selectedMsgs);
    clearSelection();
    setForwarding(messages);
  }
  // One question for all of them. "Delete for everyone" only when it works for every one.
  function deleteSelected() {
    const messages = selectedMsgs;
    const n = messages.length;
    const everyone = canDeleteForEveryone(
      messages,
      me,
      limits.deleteForAllHours,
      !!c!.left,
    );
    const run = (forAll: boolean) => {
      clearSelection();
      removeAll(messages, forAll);
    };
    const buttons: AlertButton[] = [
      ...(everyone
        ? [
            {
              text: t('delete.everyone'),
              style: 'destructive' as const,
              onPress: () => run(true),
            },
          ]
        : []),
      {text: t('delete.me'), style: 'destructive', onPress: () => run(false)},
      {text: t('cancel'), style: 'cancel'},
    ];
    // My own messages, too old to delete for everyone: say why the choice isn't there.
    const tooOld =
      !everyone &&
      !c!.left &&
      messages.some(m => m.sender === me && !m.deleted && !unsent(m)) &&
      canDeleteForEveryone(
        messages.filter(m => m.sender === me),
        me,
        Infinity,
        false,
      );
    Alert.alert(
      t('delete.messages.q', {n}),
      tooOld ? t('delete.everyone.too.old', {n: limits.deleteForAllHours}) : undefined,
      buttons,
    );
  }
  // One after another. A message not sent yet is only on this phone: it is cancelled.
  async function removeAll(messages: Message[], everyone: boolean) {
    let failure: Error | null = null;
    for (const m of messages) {
      try {
        if (unsent(m)) messenger.discard(m);
        else await messenger.remove(m, everyone);
      } catch (error: any) {
        failure = failure || error;
      }
    }
    if (failure) Alert.alert(t('app.name'), failure.message);
  }
  // The ⋮ in the selection bar: what applies to one message (as the old hold menu had).
  function moreItems(): SheetItem[] {
    const m = one;
    if (!m) return [];
    const mine = m.sender === me;
    const items: SheetItem[] = [];
    // Copy takes the whole message; this opens its text to pick a part, such as a number.
    if (hasText(m))
      items.push({
        label: t('select.text'),
        icon: 'text-outline',
        onPress: () => setPicking(m.body),
      });
    // Not on the server yet: it can be retried (Copy and Delete are in the bar).
    if (unsent(m)) {
      if (m.failed)
        items.push({
          label: t('retry'),
          icon: 'refresh-outline',
          onPress: () => retry(m),
        });
      return items;
    }
    const star = favouriteItem(m);
    if (star) items.push(star);
    // To a customer who isn't on Messenger; recorded for the monitor.
    if (canForwardToWhatsApp(m))
      items.push({
        label: t('forward.whatsapp'),
        icon: 'logo-whatsapp',
        onPress: () =>
          forwardToWhatsApp(m).catch(error =>
            Alert.alert(t('forward.whatsapp'), error.message),
          ),
      });
    // Pins are shared by the whole chat (admins only in an admins-only group).
    if (!c!.left && !(c!.onlyAdminsSend && c!.role !== 'admin')) {
      const pinned = pinned5.some(p => p.id === m.id);
      items.push({
        label: pinned ? t('message.unpin') : t('message.pin'),
        icon: pinned ? 'pin' : 'pin-outline',
        onPress: () =>
          messenger
            .pin(m, !pinned)
            .catch(error => Alert.alert(t('pin'), error.message)),
      });
    }
    if (limits.translation && m.body && m.kind !== 'location') {
      if (m.translation)
        items.push({
          label: t('show.original'),
          icon: 'language-outline',
          onPress: () => translate(m, null),
        });
      if (m.translation?.lang !== 'ar')
        items.push({
          label: t('translate.ar'),
          icon: 'language-outline',
          onPress: () => translate(m, 'ar'),
        });
      if (m.translation?.lang !== 'en')
        items.push({
          label: t('translate.en'),
          icon: 'language-outline',
          onPress: () => translate(m, 'en'),
        });
    }
    if (!c!.left && canEdit(m, me, limits.editMinutes))
      items.push({
        label: t('edit'),
        icon: 'create-outline',
        onPress: () => {
          setReplyTo(null);
          setEditing(m);
        },
      });
    else if (!c!.left && canEdit(m, me, Infinity))
      // Too old to edit: the option stays, and says why instead of vanishing.
      items.push({
        label: t('edit'),
        icon: 'create-outline',
        onPress: () =>
          Alert.alert(t('edit'), t('edit.too.old', {n: limits.editMinutes})),
      });
    if (mine)
      items.push({
        label: t('message.info'),
        icon: 'information-circle-outline',
        onPress: () => showInfo(m),
      });
    // Someone else's message: report it to HR (App Store guideline 1.2).
    if (!mine && m.sender !== ASSISTANT)
      items.push({
        label: t('report'),
        icon: 'flag-outline',
        danger: true,
        onPress: () =>
          setReporting({
            user: m.sender,
            name: personOf(messenger.people, m.sender).name,
            conversationId: id,
            message: m,
          }),
      });
    // Each ends selecting, as in WhatsApp.
    return items.map(item => ({
      ...item,
      onPress: () => {
        clearSelection();
        item.onPress();
      },
    }));
  }
  function translate(m: Message, lang: 'ar' | 'en' | null) {
    messenger
      .translate(m, lang)
      .catch(error => Alert.alert(t('translate'), error.message));
  }
  async function showInfo(m: Message) {
    try {
      const {members} = await relay('messages.info', {messageId: m.id});
      setInfo({m, members});
    } catch (error: any) {
      Alert.alert(t('message.info'), error.message);
    }
  }

  // The reactions above the chat for the one message held (not one still on its way).
  const stripFor = strip && one && !c.left && !unsent(one) ? one : null;
  const reaction = stripFor?.reactions.find(r => r.user === me)?.emoji;
  const more = selecting ? moreItems() : [];
  const forwardModal = (
    <ForwardModal messages={forwarding} onClose={() => setForwarding(null)} />
  );
  return (
    <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
      {selecting ? (
        // Messages selected: the header becomes their actions, as in WhatsApp.
        <View style={styles.header}>
          <Pressable
            onPress={clearSelection}
            style={styles.hBtn}
            accessibilityLabel={t('cancel.selection')}>
            <Ionicons name="close" size={24} color="#fff" />
          </Pressable>
          <Text
            style={[styles.title, styles.count]}
            numberOfLines={1}
            accessibilityLabel={t('selected', {n: selectedMsgs.length})}>
            {selectedMsgs.length}
          </Text>
          {canReplySelected ? (
            <Pressable
              onPress={replySelected}
              style={styles.hBtn}
              accessibilityLabel={t('reply')}>
              <Ionicons name="arrow-undo" size={21} color="#fff" style={mirror()} />
            </Pressable>
          ) : null}
          {canCopySelected ? (
            <Pressable
              onPress={copySelected}
              style={styles.hBtn}
              accessibilityLabel={t('copy')}>
              <Ionicons name="copy-outline" size={21} color="#fff" />
            </Pressable>
          ) : null}
          {canForwardSelected ? (
            <Pressable
              onPress={forwardSelected}
              style={styles.hBtn}
              accessibilityLabel={t('forward')}>
              <Ionicons name="arrow-redo" size={21} color="#fff" style={mirror()} />
            </Pressable>
          ) : null}
          <Pressable
            onPress={deleteSelected}
            style={styles.hBtn}
            accessibilityLabel={t('delete')}>
            <Ionicons name="trash-outline" size={21} color="#fff" />
          </Pressable>
          {more.length ? (
            <Pressable
              onPress={() => setMoreOpen(true)}
              style={styles.hBtn}
              accessibilityLabel={t('more.options')}>
              <Ionicons name="ellipsis-vertical" size={21} color="#fff" />
            </Pressable>
          ) : null}
        </View>
      ) : search.open ? (
        <ChatSearchBar search={search} />
      ) : (
        <View style={styles.header}>
          <Pressable
            onPress={() => navigation.goBack()}
            style={styles.hBtn}
            accessibilityLabel={t('back')}>
            <Ionicons name="arrow-back" size={23} color="#fff" style={mirror()} />
          </Pressable>
          <Pressable
            style={styles.who}
            onPress={() => navigation.navigate('Info', {id})}>
            <Avatar
              person={peer}
              group={c.kind === 'group'}
              groupId={c.id}
              image={c.image}
              size={38}
            />
            <View style={{flex: 1}}>
              <Text style={styles.title} numberOfLines={1}>
                {title}
              </Text>
              {status ? (
                <Text style={styles.status} numberOfLines={1}>
                  {status}
                </Text>
              ) : null}
            </View>
          </Pressable>
          {callable ? (
            <>
              <Pressable
                onPress={() => call(true)}
                style={styles.hBtn}
                accessibilityLabel={t('call.video')}
                testID="chat-call-video">
                <Ionicons name="videocam" size={22} color="#fff" />
              </Pressable>
              <Pressable
                onPress={() => call(false)}
                style={styles.hBtn}
                accessibilityLabel={t('call.voice')}
                testID="chat-call-voice">
                <Ionicons name="call" size={20} color="#fff" />
              </Pressable>
              {waveExt ? (
                <Pressable
                  onPress={waveCall}
                  style={styles.hBtn}
                  accessibilityLabel={`${t('call.wave')} ${waveExt}`}>
                  <MaterialCommunityIcons name="deskphone" size={22} color="#fff" />
                </Pressable>
              ) : null}
            </>
          ) : null}
          <Pressable
            onPress={search.start}
            style={styles.hBtn}
            accessibilityLabel={t('search.chat')}>
            <Ionicons name="search" size={21} color="#fff" />
          </Pressable>
        </View>
      )}
      {live &&
      callable &&
      // Its ringing screen (or the call itself) is already on this phone.
      !inThisCall &&
      // Still "ringing" but not ringing here (the ring stopped, or never reached this
      // phone): a group call under way can be joined like any other.
      !(myState === 'ringing' && !live.answeredAt) &&
      // Your own call still ringing can't be moved; it has nothing to move yet.
      !(myState === 'joined' && !live.answeredAt) ? (
        <Pressable
          style={styles.callbar}
          onPress={() =>
            calls.join(live, myState === 'joined' ? live.video : false)
          }>
          <Ionicons
            name={live.video ? 'videocam' : 'call'}
            size={16}
            color="#fff"
          />
          <Text style={styles.callbarText}>
            {/* Joining moves the call here; the other device drops out of it. */}
            {myState === 'joined' ? t('callbar.move') : t('callbar.join')}
          </Text>
        </Pressable>
      ) : null}
      <ConnectionBar messenger={messenger} />
      <NowPlaying chatId={id} onJump={jumpTo} />
      {pinned5.length ? (
        <Pressable
          style={styles.pinBar}
          onPress={() => {
            const shown = pinned5[pinIndex % pinned5.length];
            setPinIndex(pinIndex + 1);
            jumpTo(shown.id, shown.createdAt);
          }}
          accessibilityLabel={t('pinned.message')}>
          <Ionicons name="pin" size={16} color={BRAND.accent} />
          <View style={styles.pinText}>
            <Text style={styles.pinTitle}>
              {t('pinned.message')}
              {pinned5.length > 1
                ? ` · ${t('x.of.y', {i: (pinIndex % pinned5.length) + 1, n: pinned5.length})}`
                : ''}
            </Text>
            <Text style={styles.pinBody} numberOfLines={1}>
              {pinPreview(pinned5[pinIndex % pinned5.length])}
            </Text>
          </View>
        </Pressable>
      ) : null}
      {/* The composer sits right on the keyboard on both platforms. Android runs edge to edge
          (gradle edgeToEdgeEnabled=true, React Native 0.86), so adjustResize no longer shrinks
          the window: the keyboard covers it, as on iOS, and "padding" lifts the chat by the
          part covered. That part includes the system bar below the composer (home indicator,
          Android navigation bar), which the composer's own bottom inset already leaves room
          for: the negative offset takes it out once, so there is no gap above the keyboard. */}
      <KeyboardAvoidingView
        style={{flex: 1}}
        behavior="padding"
        keyboardVerticalOffset={-insets.bottom}>
        {/* Swipe to reply needs this around the list (the app has none at its root). */}
        <GestureHandlerRootView style={styles.chat}>
          <ChatPattern />
          {requests ? (
            <RequestsBar
              onNew={() => setRequestOpen(true)}
              onHistory={() =>
                messenger.requestHistory().catch(error => Alert.alert(t('app.name'), error instanceof Error ? error.message : String(error)))
              }
            />
          ) : null}
          {tickets ? (
            <RequestsBar labels={['tk.new', 'tk.mine']} onNew={() => setTicketSheet('new')} onHistory={async () => setTicketSheet('list')} />
          ) : null}
          {soaChat ? (
            <RequestsBar labels={['soa.new', 'soa.mine']} onNew={() => setSoaSheet('new')} onHistory={async () => setSoaSheet('list')} />
          ) : null}
          {formsChat ? (
            <RequestsBar labels={['df.new', 'df.mine']} onNew={() => setFormSheet('new')} onHistory={async () => setFormSheet('list')} />
          ) : null}
          {c.buttons?.length ? (
            <ActionBar
              conv={c}
              onTap={button => messenger.tapAction(id, button)}
              onUndo={(tapId, before) => messenger.undoTap(id, tapId, before)}
              onLogs={() => setTapLogsOpen(true)}
              onBiometric={() => setBiometricOpen(true)}
              onError={error => Alert.alert(t('app.name'), error instanceof Error ? error.message : String(error))}
            />
          ) : null}
          {/* Nothing of this chat on the phone yet: placeholder bubbles until the server answers.
              A chat saved on the phone shows its messages at once instead. So does one holding
              only a message from a notification or one being sent (the list sees through to
              this): those show, with the small spinner above them while the rest comes. */}
          {!th.loaded && th.loading && !th.list.length ? (
            <View style={StyleSheet.absoluteFill} pointerEvents="none">
              <BubblesSkeleton />
            </View>
          ) : null}
          <FlatList
            ref={list}
            inverted
            data={data}
            keyExtractor={r => r.key}
            initialNumToRender={20}
            windowSize={11}
            {...notesOnScreen}
            keyboardShouldPersistTaps="handled"
            // Scrolling the messages puts the keyboard away (dragged down with the finger on
            // iOS, as in WhatsApp). The sticker tray isn't the keyboard and stays open.
            keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
            onLayout={() => {
              listLaidOut.current = true;
              placeUnread();
            }}
            onEndReachedThreshold={0.4}
            onEndReached={() =>
              th.more && !th.loading && messenger.loadMessages(id, 'older')
            }
            onScroll={e => {
              const near = e.nativeEvent.contentOffset.y < 120;
              atBottomRef.current = near;
              if (near !== atBottom) setAtBottom(near);
              messenger.setNearBottom(near);
              if (near && th.newer && !th.loading)
                messenger.loadMessages(id, 'newer');
              if (near && c.unread) messenger.markRead(id);
            }}
            scrollEventThrottle={100}
            onScrollToIndexFailed={onScrollToIndexFailed}
            ListFooterComponent={
              <>
                {/* Older messages on their way: above the oldest shown, or above the only ones
                    there yet (from a notification, being sent) while the chat first loads. Not for
                    a refresh of what shows (a chat saved on the phone being checked with the
                    server): that changes it in place. */}
                {th.loading && (th.loaded ? !!th.loadingOlder : th.list.length > 0) ? (
                  <ActivityIndicator style={{margin: 12}} color={BRAND.navy} />
                ) : null}
                {/* Room above the oldest message for the floating action buttons. */}
                {(c.buttons?.length && !c.left) || requests ? <View style={{height: requests ? 64 : 96}} /> : null}
              </>
            }
            renderItem={renderItem}
          />
          {stripFor ? (
            // The message held: react to it from here (the + opens every emoji).
            <View style={styles.stripWrap} pointerEvents="box-none">
              <View style={styles.strip}>
                {[
                  ...QUICK,
                  // My reaction from the full list shows here too, so it can be taken off.
                  ...(reaction && !QUICK.includes(reaction) ? [reaction] : []),
                ].map(e => (
                  <Pressable
                    key={e}
                    accessibilityLabel={t('react.with', {emoji: e})}
                    style={[
                      styles.quickBtn,
                      reaction === e && {backgroundColor: BRAND.accentSoft},
                    ]}
                    onPress={() => {
                      const m = stripFor;
                      clearSelection();
                      messenger
                        .react(m, e)
                        .catch(error => Alert.alert(t('app.name'), error.message));
                    }}>
                    <Text style={styles.quickEmoji}>{emojify(e, 25)}</Text>
                  </Pressable>
                ))}
                <Pressable
                  style={styles.quickMore}
                  accessibilityLabel={t('more.reactions')}
                  onPress={() => {
                    const m = stripFor;
                    clearSelection();
                    setEmojiFor(m);
                  }}>
                  <Ionicons name="add" size={22} color={BRAND.sub} />
                </Pressable>
              </View>
            </View>
          ) : null}
          {/* New messages that came while reading back: a pill says how many, so nobody
              thinks they didn't arrive. */}
          {(!atBottom || th.newer) && c.unread ? (
            <Pressable
              style={styles.newPill}
              accessibilityLabel={t('new.messages.below', {n: c.unread})}
              onPress={async () => {
                if (th.newer) await messenger.loadMessages(id);
                list.current?.scrollToOffset({offset: 0, animated: true});
              }}>
              <Ionicons name="arrow-down" size={15} color="#fff" />
              <Text style={styles.newPillText}>
                {t('new.messages.below', {n: c.unread})}
              </Text>
            </Pressable>
          ) : null}
          {!atBottom || th.newer ? (
            <Pressable
              style={styles.down}
              accessibilityLabel={t('jump.latest')}
              onPress={async () => {
                if (th.newer) await messenger.loadMessages(id);
                list.current?.scrollToOffset({offset: 0, animated: true});
              }}>
              <Ionicons name="chevron-down" size={22} color={BRAND.sub} />
              {c.unread ? (
                <Text style={styles.downBadge}>{c.unread}</Text>
              ) : null}
            </Pressable>
          ) : null}
          {requests && requestsConfig ? (
            <GeneralRequestSheet config={requestsConfig} open={requestOpen} onClose={() => setRequestOpen(false)} />
          ) : null}
          {tickets && ticketsConfig && ticketSheet === 'new' ? <NewTicketSheet config={ticketsConfig} onClose={() => setTicketSheet(null)} /> : null}
          {formsChat && formSheet === 'new' ? <NewFormSheet onClose={() => setFormSheet(null)} /> : null}
          {formsChat && formSheet === 'list' ? <FormsSheet onClose={() => setFormSheet(null)} /> : null}
          {soaChat && soaSheet === 'new' ? <NewStatementSheet onClose={() => setSoaSheet(null)} /> : null}
          {soaChat && soaSheet === 'list' ? <StatementsSheet onClose={() => setSoaSheet(null)} /> : null}
          {tickets && ticketSheet === 'list' ? <TicketsSheet me={messenger.state.me?.user ?? ''} onClose={() => setTicketSheet(null)} /> : null}
          {c.buttons?.length && c.role === 'admin' ? (
            <TapLogs
              visible={tapLogsOpen}
              conversationId={id}
              title={c.title}
              people={people}
              rules={c.buttonRules}
              onClose={() => setTapLogsOpen(false)}
            />
          ) : null}
          {c.biometric ? (
            <BiometricLogs visible={biometricOpen} conversationId={id} title={c.title} onClose={() => setBiometricOpen(false)} />
          ) : null}
        </GestureHandlerRootView>
        <SafeAreaView edges={['bottom']} style={{backgroundColor: '#f0f2f5'}}>
          <Composer
            ref={composer}
            conversationId={id}
            disabled={blocked}
            replyTo={replyTo}
            editing={editing}
            me={me}
            people={messenger.people}
            inCall={!!calls.current}
            mentionable={mentionable}
            canMentionAll={c.kind === 'group' && c.role === 'admin' && !c.left}
            onCancel={() => {
              setReplyTo(null);
              setEditing(null);
            }}
            onSend={send}
            onFiles={sendFiles}
            onPoll={c.peer === ASSISTANT ? undefined : sendPoll}
            onLocation={c.peer === ASSISTANT ? undefined : sendLocation}
            maxLength={limits.body}
            stickers={c.peer === ASSISTANT ? undefined : messenger.stickers}
            onSticker={c.peer === ASSISTANT ? undefined : sendSticker}
            onCutout={file => messenger.removeBackground(id, file)}
            commands={
              c.peer === ASSISTANT
                ? commandsForChat(
                    limits.assistantCommands ?? FALLBACK_COMMANDS,
                    messenger.state.agent?.conversationId === c.id,
                  )
                : undefined
            }
            onTyping={() => messenger.sendTyping(id)}
            draft={messenger.draftOf(id)}
            onDraft={text => messenger.setDraft(id, text)}
          />
        </SafeAreaView>
      </KeyboardAvoidingView>

      <Sheet
        visible={!!stickerFor}
        onClose={() => setStickerFor(null)}
        items={stickerFor ? [favouriteItem(stickerFor)].filter((x): x is SheetItem => !!x) : []}
        header={
          stickerFor?.file?.url ? (
            <View style={styles.stickerHeader}>
              <Image source={{uri: stickerFor.file.url}} style={styles.stickerPreview} resizeMode="contain" />
            </View>
          ) : null
        }
      />
      <Sheet visible={moreOpen && !!more.length} onClose={() => setMoreOpen(false)} items={more} />
      <SelectTextSheet
        text={picking}
        onClose={() => setPicking(null)}
        onCopyAll={text => {
          Clipboard.setStringAsync(text);
          if (Platform.OS === 'android') ToastAndroid.show(t('message.copied'), ToastAndroid.SHORT);
        }}
      />
      <EmojiPicker
        visible={!!emojiFor}
        me={me}
        onClose={() => setEmojiFor(null)}
        onPick={e => {
          const m = emojiFor;
          setEmojiFor(null);
          if (m)
            messenger
              .react(m, e)
              .catch(error => Alert.alert(t('app.name'), error.message));
        }}
      />
      <ReactionsSheet
        // The message as it is now: reactions can change while the list is open.
        message={
          reactionsFor
            ? th.list.find(x => x.id === reactionsFor.id) || reactionsFor
            : null
        }
        me={me}
        people={messenger.people}
        onClose={() => setReactionsFor(null)}
        onRemove={(m, e) =>
          messenger
            .react(m, e)
            .catch(error => Alert.alert(t('app.name'), error.message))
        }
      />
      {/* A photo or video opens in a gallery of the chat's photos and videos. Forward opens its
          picker inside the viewer's window; Reply and Go to message close the viewer first. */}
      <MediaViewer
        start={viewing}
        items={viewing ? th.list : undefined}
        latest={!th.newer}
        onClose={() => setViewing(null)}
        onReply={
          c.left
            ? undefined
            : m => {
                setViewing(null);
                setEditing(null);
                setReplyTo(m);
              }
        }
        onForward={m => setForwarding([m])}
        onGoTo={m => {
          setViewing(null);
          jumpTo(m.id, m.createdAt);
        }}
        overlay={viewing ? forwardModal : null}
      />
      {viewing ? null : forwardModal}
      <ReportModal
        target={reporting}
        blocked={!!reporting && messenger.isBlocked(reporting.user)}
        onBlock={user => messenger.block(user)}
        onClose={() => setReporting(null)}
      />

      <Modal
        visible={!!info}
        transparent
        animationType="fade"
        onRequestClose={() => setInfo(null)}>
        <Pressable style={[styles.backdrop, dirStyle()]} onPress={() => setInfo(null)}>
          <View style={styles.results}>
            <Text style={styles.resultsHead}>{t('message.info')}</Text>
            <FlatList
              data={info?.members || []}
              keyExtractor={r => r.user}
              renderItem={({item}) => (
                <View style={styles.infoRow}>
                  <Avatar
                    person={personOf(messenger.people, item.user)}
                    size={34}
                  />
                  <View style={{flex: 1}}>
                    <Text style={styles.resultWho}>
                      {personOf(messenger.people, item.user).name}
                    </Text>
                    <Text style={styles.resultText}>
                      {item.playedAt
                        ? t('info.played', {when: `${dayLabel(item.playedAt)} ${time(item.playedAt)}`})
                        : item.readAt
                        ? t('info.read', {when: `${dayLabel(item.readAt)} ${time(item.readAt)}`})
                        : item.deliveredAt
                        ? t('info.delivered', {
                            when: `${dayLabel(item.deliveredAt)} ${time(item.deliveredAt)}`,
                          })
                        : t('info.sent')}
                    </Text>
                  </View>
                  <Ionicons
                    name={
                      item.playedAt
                        ? 'mic'
                        : item.readAt || item.deliveredAt
                        ? 'checkmark-done'
                        : 'checkmark'
                    }
                    size={18}
                    color={
                      item.playedAt || item.readAt ? BRAND.read : BRAND.muted
                    }
                  />
                </View>
              )}
            />
          </View>
        </Pressable>
      </Modal>
    </SafeAreaView>
  );
}

export function ForwardModal({
  message,
  messages,
  onClose,
}: {
  message?: Message | null;
  // Several messages (selected in a chat): sent oldest first.
  messages?: Message[] | null;
  onClose: () => void;
}) {
  const {messenger} = useMessenger();
  const [selected, setSelected] = useState<Target[]>([]);
  // My own message, sent after the forwarded ones in each chat chosen.
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [toastView, toast] = useToast();
  const items = useMemo(
    () => (messages?.length ? messages : message ? [message] : null),
    [message, messages],
  );
  useEffect(() => {
    setSelected([]);
    setNote('');
  }, [items]);
  const chats = useMemo(
    () =>
      [...messenger.convs.values()]
        .filter(c => !c.left && !(c.onlyAdminsSend && c.role !== 'admin'))
        .sort(
          (a, b) =>
            +new Date(b.last?.at || b.createdAt) -
            +new Date(a.last?.at || a.createdAt),
        ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [messenger.convs, items],
  );
  async function send() {
    if (!items || !selected.length) return;
    setBusy(true);
    try {
      // Through the outgoing queue: each chat gets them in the order they were written, then
      // the note. Offline they wait (shown as pending) and go when the connection is back.
      const {chats: n, failed} = await messenger.forward(items, selected, note);
      onClose();
      if (n) {
        const what = t('fwd.messages', {n: items.length});
        const chats = t('fwd.chats', {n});
        toast(
          messenger.state.connection === 'offline'
            ? t('fwd.later', {what, chats})
            : t('fwd.done', {what, chats}),
        );
      }
      // Only what was refused in the end (or a new chat that couldn't be opened) is reported.
      failed.then(names => {
        if (names.length)
          Alert.alert(t('forward'), t('fwd.failed', {names: joinNames(names)}));
      });
    } catch (error: any) {
      Alert.alert(t('forward'), error.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
    {toastView}
    <Modal visible={!!items} animationType="slide" onRequestClose={onClose}>
      <SafeAreaProvider>
      <SafeAreaView style={[{flex: 1, backgroundColor: '#fff'}, dirStyle()]}>
        <View style={styles.header}>
          <Pressable
            onPress={onClose}
            style={styles.hBtn}
            accessibilityLabel={t('close')}>
            <Ionicons name="close" size={24} color="#fff" />
          </Pressable>
          <Text style={[styles.title, {flex: 1}]}>{t('forward.to')}</Text>
        </View>
        <Picker
          people={messenger.people}
          me={messenger.me}
          chats={chats}
          multiple
          selected={selected}
          onToggle={target =>
            setSelected(s =>
              s.some(x =>
                target.user
                  ? x.user === target.user
                  : x.conversationId === target.conversationId,
              )
                ? s.filter(x =>
                    target.user
                      ? x.user !== target.user
                      : x.conversationId !== target.conversationId,
                  )
                : s.length >= MAX_FORWARD
                ? (Alert.alert(t('forward'), t('fwd.max', {n: MAX_FORWARD})),
                  s)
                : [...s, target],
            )
          }
        />
        {selected.length ? (
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
            <View style={styles.forwardBar}>
              <TextInput
                style={[styles.forwardNote, fieldAlign(note)]}
                value={note}
                onChangeText={setNote}
                placeholder={t('add.message')}
                placeholderTextColor={BRAND.sub}
                multiline
                maxLength={messenger.state.limits.body}
                accessibilityLabel={t('add.message')}
              />
              <Pressable
                style={styles.forwardSend}
                onPress={send}
                disabled={busy}
                accessibilityLabel={t('send')}>
                {busy ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <Ionicons name="send" size={22} color="#fff" style={mirror()} />
                )}
              </Pressable>
            </View>
          </KeyboardAvoidingView>
        ) : null}
      </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
    </>
  );
}
// As many chats as one forward may go to (WhatsApp allows 5 only for often-forwarded
// messages; the panel has no limit of its own).
const MAX_FORWARD = 20;

const pinPreview = (m: Message) =>
  m.kind === 'voice'
    ? t('preview.voice')
    : m.kind === 'image'
    ? `📷 ${m.body || t('photo')}`
    : m.kind === 'file'
    ? `📄 ${m.file?.name || t('file')}`
    : m.body.replace(/\s+/g, ' ');

const styles = StyleSheet.create({
  stickerHeader: {alignItems: 'center', paddingVertical: 12},
  stickerPreview: {width: 180, height: 180},
  pinBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: '#fff',
    borderBottomWidth: 1,
    borderBottomColor: BRAND.line,
  },
  pinText: {flex: 1},
  pinTitle: {color: BRAND.accent, fontSize: 12, fontWeight: '700'},
  pinBody: {color: BRAND.text, fontSize: 14},
  root: {flex: 1, backgroundColor: BRAND.navy},
  center: {flex: 1, alignItems: 'center', justifyContent: 'center'},
  goneText: {color: BRAND.text, fontSize: 16, marginTop: 12},
  goneBack: {marginTop: 18, paddingHorizontal: 22, paddingVertical: 10},
  goneBackText: {color: BRAND.accent, fontSize: 16, fontWeight: '700'},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: BRAND.navy,
    paddingHorizontal: 4,
    paddingVertical: 6,
    minHeight: 56,
  },
  hBtn: {padding: 10},
  who: {flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10},
  title: {color: '#fff', fontSize: 17, fontWeight: '700'},
  status: {color: '#c7d2e0', fontSize: 12.5},
  callbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#16a34a',
    paddingVertical: 8,
  },
  callbarText: {color: '#fff', fontWeight: '600'},
  chat: {flex: 1, backgroundColor: BRAND.chat},
  unreadWrap: {
    alignItems: 'center',
    marginVertical: 8,
    backgroundColor: 'rgba(255,255,255,0.7)',
    paddingVertical: 4,
  },
  unreadText: {color: BRAND.accent, fontWeight: '700', fontSize: 12.5},
  dayWrap: {alignItems: 'center', marginVertical: 8},
  day: {
    backgroundColor: '#fff',
    color: BRAND.sub,
    fontSize: 12,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    overflow: 'hidden',
  },
  down: {
    position: 'absolute',
    end: 12,
    bottom: 12,
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 3,
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 3,
  },
  newPill: {
    position: 'absolute',
    alignSelf: 'center',
    bottom: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 18,
    backgroundColor: BRAND.accent,
    elevation: 3,
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 3,
  },
  newPillText: {color: '#fff', fontSize: 13, fontWeight: '700'},
  downBadge: {
    position: 'absolute',
    top: -6,
    end: -2,
    backgroundColor: BRAND.accent,
    color: '#fff',
    fontSize: 11,
    fontWeight: '700',
    paddingHorizontal: 6,
    borderRadius: 9,
    overflow: 'hidden',
  },
  count: {flex: 1, marginStart: 6},
  stripWrap: {
    position: 'absolute',
    top: 10,
    left: 0,
    right: 0,
    alignItems: 'center',
  },
  strip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 28,
    backgroundColor: '#fff',
    elevation: 6,
    shadowColor: '#000',
    shadowOpacity: 0.18,
    shadowRadius: 6,
    shadowOffset: {width: 0, height: 2},
  },
  quickBtn: {padding: 5, borderRadius: 22},
  quickEmoji: {fontSize: 25},
  quickMore: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: BRAND.bg,
  },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.35)',
    justifyContent: 'center',
    padding: 20,
  },
  results: {
    backgroundColor: '#fff',
    borderRadius: 14,
    maxHeight: '75%',
    paddingVertical: 8,
  },
  resultsHead: {
    fontWeight: '700',
    fontSize: 16,
    color: BRAND.text,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  resultWho: {color: BRAND.text, fontWeight: '600', fontSize: 13.5},
  resultText: {color: BRAND.sub, fontSize: 13.5},
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  forwardBar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: BRAND.line,
    backgroundColor: '#f0f2f5',
  },
  forwardNote: {
    flex: 1,
    maxHeight: 110,
    minHeight: 44,
    backgroundColor: '#fff',
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingTop: 11,
    paddingBottom: 11,
    fontSize: 16,
    color: BRAND.text,
  },
  forwardSend: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: BRAND.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
