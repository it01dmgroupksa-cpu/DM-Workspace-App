import {setErrorReportUrl} from './errorLog';
import {readGeneralRequests, type GeneralRequests} from './generalRequests';
import {readItTickets, type ItTickets} from './itTickets';
import {readStatements, type StatementsConfig} from './statements';
import {readDmForms, type DmFormsConfig} from './dmForms';
import {DEFAULT_BOTS, readBots} from './services';
import {clearFlags, setFlags} from '../flags/flags';
import {refreshPendingSoon, setPendingSource, touchesPending} from './waiting';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {AppOffer} from './appInstaller';
import {AppState} from 'react-native';
import EventSource from 'react-native-sse';
import NetInfo from '@react-native-community/netinfo';
import {cancelRemoteUpload, relay, removeBackground, uploadFile, withStatus} from './api';
import {convTitle, personOf, uid} from './format';
import {
  backoff,
  createChatCache,
  dropFile,
  keepFile,
  loadDirectoryCache,
  loadDrafts,
  loadOutbox,
  loadSeq,
  relayedServerError,
  saveDirectoryCache,
  saveDrafts,
  saveOutbox,
  transient,
  wipe,
  type OutItem,
  type SavedList,
} from './outbox';
import {onBeforeSignOut} from './session';
import {loadAvatars} from './avatarCache';
import {ASSISTANT} from './config';
import {
  agentAvailable,
  askAgent,
  languageOf,
  openAgent,
  routeToAgent,
} from './agent';
import {searchCached} from './search';
import {loadBlocked, saveBlocked, sendReport, syncBlockedCalls} from './blocks';
import {createStickerLibrary, type CompanySticker, type Sticker} from './stickers/library';
import type {
  Call,
  Change,
  ChangesPage,
  Conversation,
  FileInfo,
  Hidden,
  Limits,
  Message,
  MessageLocation,
  Person,
} from './types';
import {coordsText} from './location';
import {language, t} from './i18n';
import {commandsFrom, isCommandText} from './assistantCommands';
import {linkExpiring, previewImageExpiring} from './links';

type Thread = {
  // Replaced, never changed in place: a new list means something in it changed, which is
  // how ChatScreen knows to rebuild its rows (and leaves them alone for typing, progress…).
  list: Message[];
  more: boolean;
  newer: boolean;
  loading: boolean;
  // The load running is for older messages (the spinner above them); a refresh of the shown
  // list, or anything else, shows none.
  loadingOlder?: boolean;
  loaded: boolean;
  stale?: boolean;
  // Counts each time the whole list was replaced (latest page, a window of history), so a
  // refresh that started before can tell its pages no longer fit.
  gen?: number;
  // When the loaded pages above the latest one were last fetched again (refreshThread).
  checkedAt?: number;
};
// {around}: a window around one message (search, quotes). {after}: the page that starts
// right after a moment (the first unread message, from the chat's read position).
type Mode = 'latest' | 'older' | 'newer' | {around: string; at?: string} | {after: string};
// The largest message id: a cursor at a moment with this id skips messages at that very time.
const LAST_ID = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
const byTime = (a: Message, b: Message) =>
  +new Date(a.createdAt) - +new Date(b.createdAt);
type CallListener = (call: Call) => void;
// The live stream counts as healthy after staying up this long (then a drop retries fast again).
const HEALTHY_AFTER = 30_000;
// How long a dropped stream may take to come back before "Connecting…" shows.
const QUIET_RECONNECT = 4_000;
// The panel writes a heartbeat (": ping") on the stream every 25 seconds. A stream silent
// for longer than this is dead even if the phone doesn't know yet (Wi-Fi to mobile data
// leaves the old connection hanging): it is replaced.
const STALE_AFTER = 45_000;
const WATCH_EVERY = 10_000;
// The panel's stream tickets last 2 minutes and may be used more than once. One younger than
// this opens the stream straight away, so coming back to the app skips asking for a ticket.
const TICKET_FRESH = 90_000;
// Without a way to see the heartbeat: a catch-up this often while the app is open.
const CHECK_EVERY = 30_000;
// The directory is asked for again when the copy on the phone is older than this, or when
// someone not in it shows up (at most every 5 minutes).
const DIRECTORY_FRESH = 2 * 3_600_000;
const DIRECTORY_UNKNOWN = 5 * 60_000;
// Waits between reconnects after a dropped stream (the first one quick, for a short blip),
// and between catch-ups while the live stream keeps failing: each 50–100% of this, so phones
// coming back together don't all retry at the same moment.
const RECONNECT_STEPS = [1_000, 5_000, 10_000, 20_000, 40_000, 60_000];
const POLL_STEPS = [5_000, 10_000, 20_000, 40_000, 60_000];
// One catch-up reads at most this many pages of changes (500 each); the next one goes on.
const CHANGE_PAGES = 40;
// Stream changes that name a chat are gathered this long, then asked for together; a failed
// round tries again after FLUSH_RETRY.
const FLUSH_AFTER = 250;
// Seeded messages of chats not known yet that wait for the chat list.
const SEEDS_KEPT = 20;
const FLUSH_RETRY = 5_000;
// Tries in a row (with a network) before a chat that won't answer is left for later.
const CONV_TRIES = 3;
// A relay that refused changes.since is asked again after this long.
const SINCE_RETRY = 30 * 60_000;
// Every this many 5-minute checks (about hourly), the full catch-up instead of the exact one.
const FULL_EVERY = 12;
// The panel failing on its side (relayedServerError in outbox.ts): worth retrying, not a refusal, at first. It covers lasting faults too (a bad row
// in the change log the stream's replay can't get past either): this many in a row with a
// network, or failing this long since the first, and it counts as a refusal.
const RELAYED_TRIES = 3;
const RELAYED_SENDS = 20; // a message: about 15 minutes of retries (backoff)
const RELAYED_FOR = 15 * 60_000;
export const stepDelay = (steps: number[], n: number) =>
  steps[Math.max(0, Math.min(n, steps.length - 1))] * (0.5 + Math.random() * 0.5);

const DEFAULT_LIMITS: Limits = {
  body: 10000, // the panel's LIMITS.body; bootstrap sends the one in force
  fileBytes: 200 * 1048576,
  editMinutes: 15,
  deleteForAllHours: 48,
  translation: false,
  callsEnabled: false,
};

// What the connection bar shows. "online" only once the panel's live stream answered,
// never just because the phone has a network.
export type Connection = 'offline' | 'connecting' | 'online';

export function createMessenger(me: string, render: () => void) {
  const people = new Map<string, Person>();
  // Counts every person added or replaced, so a chat redraws its bubbles' names only when one
  // could have changed (ChatScreen). Last seen is changed in place and doesn't count.
  let peopleVersion = 0;
  const setPerson = people.set.bind(people);
  people.set = (user: string, person: Person) => {
    peopleVersion += 1;
    return setPerson(user, person);
  };
  const convs = new Map<string, Conversation>();
  const threads = new Map<string, Thread>();
  const typing = new Map<string, Map<string, ReturnType<typeof setTimeout>>>();
  const liveCalls = new Map<string, Call>();
  const hidden = new Set<string>();
  // People this employee blocked (blocks.ts): their messages and calls stay hidden.
  const blocked = new Set<string>();
  const callListeners = new Set<CallListener>();
  const callEvents = new Map<string, number>(); // call id -> when its last live event came
  // The company sticker set (bootstrap). Its picture links last a day: once they are 12 hours
  // old, the next look at the tray asks the panel for fresh ones.
  let companyStickers: CompanySticker[] = [];
  let companyAt = 0;
  function setCompanyStickers(list: unknown) {
    companyStickers = Array.isArray(list)
      ? list.filter((x: any) => x && typeof x.id === 'string' && typeof x.url === 'string')
      : [];
    companyAt = Date.now();
  }
  function currentCompanyStickers() {
    if (companyAt && Date.now() - companyAt > 12 * 3_600_000) {
      companyAt = Date.now();
      relay('bootstrap')
        .then(b => {
          setCompanyStickers(b.companyStickers);
          setFlags(me, b.flags);
          render();
        })
        .catch(() => {
          companyAt = 1; // try again next time
        });
    }
    return companyStickers;
  }
  // This employee's stickers on this phone (company, recent, favourites, my stickers, the pack).
  const stickers = createStickerLibrary(me, () => render(), currentCompanyStickers);
  const state = {
    ready: false,
    error: '',
    me: null as Person | null,
    limits: DEFAULT_LIMITS,
    // The CEO agent's Durar Assistant chat, when this person may use the CEO agent.
    agent: null as {conversationId: string; chatId: string} | null,
    active: null as string | null,
    foreground: AppState.currentState === 'active',
    nearBottom: true,
    connection: 'connecting' as Connection,
    syncing: false,
    // Showing the phone's saved copy; the server hasn't answered yet.
    cached: false,
    // The phone's saved chats were looked for at start (found or not): before that the chat
    // list shows nothing, after it (still not ready) placeholder rows until the server answers.
    savedChecked: false,
    // The newest Android app (APK) the panel offers (AppUpdatePrompt, appInstaller.ts).
    androidApp: null as AppOffer | null,
    // The General requests bot (flag messenger.general_requests): its chat shows New request / Request history.
    generalRequests: null as GeneralRequests | null,
    // The IT support bot (flag messenger.it_tickets): its chat shows New ticket / My tickets.
    itTickets: null as ItTickets | null,
    statements: null as StatementsConfig | null,
    dmForms: null as DmFormsConfig | null,
    // Who the bots are (their chats make the Services tab), from the panel.
    bots: DEFAULT_BOTS,
    // The live connection dropped; the next catch-up shows "Syncing messages".
    recovering: false,
  };
  // Every change to chats or messages re-renders and, a moment later, saves what changed to
  // the phone (createChatCache writes only the records that changed). Typing, last seen and
  // upload progress only re-render (render()): nothing to save.
  const chatCache = createChatCache(me);
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let chatsChanged = false;
  // The panel numbers every Messenger change (its change log). lastSeq: the newest one applied
  // here, so a catch-up asks only for what came after it (changes.since) and a new stream
  // resumes after it. savedSeq: the one on the phone.
  let lastSeq = 0;
  let savedSeq = 0;
  function bump() {
    render();
    chatsChanged = true;
    saveSoon();
  }
  function saveSoon() {
    if (!saveTimer && state.ready)
      saveTimer = setTimeout(() => {
        saveTimer = null;
        saveChats();
      }, 2500);
  }
  // A change was applied: its number moves lastSeq on, never back. It is written in the same
  // save as the chats (saveChats: a moment later, and at once when the app leaves). Chats
  // restored from the phone still load again when opened (stale), so a saved chat older than
  // the saved number does no harm.
  function noteSeq(seq?: number) {
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq <= lastSeq) return;
    lastSeq = seq;
    saveSoon();
  }
  function saveChats() {
    if (closed || !state.ready) return;
    // The chat list is back from the phone but not yet each chat's messages: later.
    if (!messagesBack) return saveSoon();
    // A window of older history, or a chat not reloaded since the phone may have missed
    // something (stale: restored at start, or after a full catch-up), isn't saved: its saved
    // copy stays as it is until the panel's latest page replaces the list.
    const lists = new Map<string, Message[] | null>();
    for (const [id, th] of threads)
      if (th.loaded) lists.set(id, th.newer || th.stale ? null : th.list);
    const chats = chatsChanged;
    chatsChanged = false;
    // The change number as it is now: chats saved from their live list are whole up to it, and
    // it is written in the same save, after them (never before the chats it covers).
    const writeSeq = lastSeq !== savedSeq;
    savedSeq = lastSeq;
    chatCache.save({
      convs,
      threads: lists,
      chats,
      people: users =>
        [...users].map(u => people.get(u)).filter(Boolean) as Person[],
      seq: lastSeq,
      writeSeq,
    });
  }
  // Leaving the app: what waits to be saved is saved now (the phone may stop the app).
  function flushSave() {
    if (!saveTimer) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    saveChats();
  }
  // ---------- outgoing queue ----------
  let outbox: OutItem[] = [];
  let sendingNow = false; // the message lane is sending
  const uploading = new Set<string>(); // clientIds whose file is uploading now
  // After a network failure, when an item may be tried again (clientId -> time). Only in
  // memory: after a restart, or when the connection comes back, everything goes at once.
  const retryAt = new Map<string, number>();
  let outboxTimer: ReturnType<typeof setTimeout> | null = null;
  const progress = new Map<string, number>(); // clientId -> 0..1 while uploading
  const cancels = new Map<string, () => void>();
  const drafts = new Map<string, string>();
  let draftTimer: ReturnType<typeof setTimeout> | null = null;
  let network = true;
  let streamUp = false;
  function setConnection() {
    const next: Connection = !network
      ? 'offline'
      : streamUp
      ? 'online'
      : 'connecting';
    if (next !== state.connection) {
      state.connection = next;
      render();
    }
  }
  let stream: EventSource<any> | null = null;
  let failures = 0;
  let healthy: ReturnType<typeof setTimeout> | null = null;
  let grace: ReturnType<typeof setTimeout> | null = null;
  let poll: ReturnType<typeof setTimeout> | null = null;
  let polls = 0; // catch-ups since the live stream started failing (their waits grow)
  let retry: ReturnType<typeof setTimeout> | null = null;
  // When the current stream last received anything (a heartbeat included), and the timer
  // that checks it is still alive.
  let heardAt = 0;
  let watchdog: ReturnType<typeof setInterval> | null = null;
  let closed = false;

  const thread = (id: string) => {
    if (!threads.has(id))
      threads.set(id, {
        list: [],
        more: false,
        newer: false,
        loading: false,
        loaded: false,
      });
    return threads.get(id)!;
  };
  function upsert(m: Message) {
    const th = thread(m.conversationId);
    const list = th.list.slice();
    const i = list.findIndex(
      x =>
        x.id === m.id ||
        (!!m.clientId && x.clientId === m.clientId && x.sender === m.sender),
    );
    if (i >= 0) {
      const next: Message = {
        ...list[i],
        ...m,
        pending: m.pending || false,
        failed: m.failed || false,
      };
      // The panel's copy of a message the phone only had from a notification: it replaces it.
      if (!m.seeded) delete next.seeded;
      if (
        !('translation' in m) &&
        m.editedAt &&
        m.editedAt !== list[i].editedAt
      )
        delete next.translation;
      list[i] = next;
      // My message now carries the server's time. A photo that finished uploading after a
      // text written later goes after that text, as it did for everyone else.
      if (next.createdAt !== th.list[i].createdAt) list.sort(byTime);
    } else {
      list.push(m);
      list.sort(byTime);
    }
    th.list = list;
  }
  // Chats restored at start whose saved copy is whole up to the saved change number (its upTo
  // stamp): once every change after that number is applied, their lists are whole again. A
  // chat made stale again meanwhile (a conversation change that couldn't be reloaded) leaves.
  const restoredWhole = new Set<string>();
  // The newest message of a chat's list the panel sent (not one still sending or only seeded).
  function newestId(th: Thread) {
    for (let i = th.list.length - 1; i >= 0; i--) {
      const m = th.list[i];
      if (!m.pending && !m.failed && !m.seeded) return m.id;
    }
    return undefined;
  }
  function staleAgain(id: string) {
    const th = threads.get(id);
    if (th) th.stale = true;
    restoredWhole.delete(id);
  }
  // cleared: whether a newer clearedAt (the chat cleared on another device) drops what the
  // phone holds of the chat from then or before; not for rows saved on the phone, nor for a
  // clear made here (settings does that itself).
  function mergeConv(c: Conversation, cleared = true) {
    const before = convs.get(c.id)?.clearedAt;
    convs.set(c.id, {...convs.get(c.id), ...c});
    if (cleared && c.clearedAt && (!before || new Date(c.clearedAt) > new Date(before)))
      clearedElsewhere(c.id, c.clearedAt);
  }
  // Cleared on another device: the messages up to `at` go from memory and from the phone's
  // saved copy, as a clear here does; the open chat loads again.
  function clearedElsewhere(id: string, at: string) {
    const upTo = new Date(at).getTime();
    const th = threads.get(id);
    const held = !!th?.list.some(
      m => !m.pending && !m.failed && new Date(m.createdAt).getTime() <= upTo,
    );
    chatCache.clearTo(id, at);
    if (!held) return;
    threads.delete(id);
    if (id === state.active) loadMessages(id);
    bump();
  }
  function mergePeople(list?: Record<string, Person> | Person[]) {
    for (const p of Array.isArray(list) ? list : Object.values(list || {}))
      if (!people.has(p.user) || !people.get(p.user)!.employee)
        people.set(p.user, {...people.get(p.user), ...p});
  }

  // ---------- incoming ----------
  function onMessage(m: Message) {
    // An approval card came or changed (someone decided it): "Waiting for me" reads again soon, for
    // someone who decides cards (or whom this card names).
    if (touchesPending(m.approval, me)) refreshPendingSoon();
    const c = convs.get(m.conversationId);
    if (!c) return refreshConv(m.conversationId);
    if (hidden.has(m.id)) return;
    notePerson(m.sender);
    const th = thread(m.conversationId);
    // A message only seeded from a notification isn't known yet, and the last message a seed
    // wrote doesn't count as the panel's: the panel's copy is still new to the unread count
    // unless the panel's own chat row already named it (which replaced that last message).
    const had = th.list.find(x => x.id === m.id);
    const known = !!had && !had.seeded;
    const fresh =
      !known &&
      (!c.last ||
        ((c.last.id !== m.id || seededLast.get(c.id) === c.last) && new Date(m.createdAt) >= new Date(c.last.at)));
    // A change to a message this chat doesn't hold in memory (older history saved on the
    // phone), or to a list that isn't saved (older history on screen, a stale chat): the
    // phone's saved copy is changed where it is. Nothing happens when the phone doesn't have it.
    if (!known || th.newer || th.stale) chatCache.patch(m.conversationId, m);
    // Older than everything loaded, with more history before it: an edit, reaction or deletion
    // of a message not shown, not a new one. It isn't put in the middle of nowhere.
    const first = th.list.find(x => !x.pending && !x.failed);
    const older =
      !known && th.loaded && th.more && !!first && new Date(m.createdAt) < new Date(first.createdAt);
    // While older history is on screen, a new message waits for "jump to latest".
    if ((known || !th.newer) && !older) upsert(m);
    refreshPinned(m);
    if (
      !c.last ||
      new Date(m.createdAt) >= new Date(c.last.at) ||
      c.last.id === m.id
    )
      c.last = {
        id: m.id,
        sender: m.sender,
        kind: m.kind,
        body: m.body,
        file: m.file?.name,
        deleted: m.deleted,
        sticker: m.sticker,
        at: m.createdAt,
      };
    if (
      fresh &&
      m.sender !== me &&
      !m.deleted &&
      m.kind !== 'system' &&
      !blocked.has(m.sender)
    ) {
      typing.get(c.id)?.delete(m.sender);
      const looking =
        state.active === c.id &&
        state.foreground &&
        state.nearBottom &&
        !th.newer;
      if (looking) markRead(c.id);
      else {
        c.unread = (c.unread || 0) + 1;
        if (m.mentionAll || m.mentions?.includes(me)) c.mentioned = true;
        delivered();
      }
    }
    // An archived chat stays archived when a message comes or I send one (WhatsApp's "Keep
    // chats archived"); its unread messages count on the Archived row, not the app badge.
    bump();
  }
  // A message a notification carried, put in its chat at once (also offline), as only a local
  // copy: never saved (the chat cache skips it), never moves a change number, stamp or unread
  // count, and replaced whole by the panel's own copy. A chat showing older history gets it in
  // the chat list's last message only. A chat the phone doesn't know waits (up to SEEDS_KEPT
  // messages) for the saved chats and the panel's list, then is dropped if still unknown.
  // The last message a seed wrote (in memory only, never saved): when the panel's copy comes
  // while c.last is still that very object, the message is still new to the unread count.
  const seededLast = new Map<string, Conversation['last']>();
  let waitingSeeds: Message[] = [];
  function seed(m: Message) {
    if (state.ready && !state.cached && !convs.has(m.conversationId)) return;
    if (!state.ready || !convs.has(m.conversationId)) {
      if (!waitingSeeds.some(x => x.id === m.id))
        waitingSeeds = [...waitingSeeds, m].slice(-SEEDS_KEPT);
      return;
    }
    place(m);
  }
  // Seeds that waited: the ones whose chat is known now go in; at the end of the panel's
  // answer (final) the rest are dropped.
  function placeWaiting(final: boolean) {
    const rest: Message[] = [];
    for (const m of waitingSeeds)
      if (convs.has(m.conversationId)) place(m);
      else if (!final) rest.push(m);
    waitingSeeds = rest;
  }
  function place(m: Message) {
    const c = convs.get(m.conversationId);
    if (!c || hidden.has(m.id)) return;
    const th = thread(m.conversationId);
    if (th.list.some(x => x.id === m.id)) return;
    const first = th.list.find(x => !x.pending && !x.failed);
    const older =
      th.loaded && th.more && !!first && new Date(m.createdAt) < new Date(first.createdAt);
    if (!th.newer && !older) upsert({...m, seeded: true});
    if (!c.last || (c.last.id !== m.id && new Date(m.createdAt) >= new Date(c.last.at))) {
      c.last = {
        id: m.id,
        sender: m.sender,
        kind: m.kind,
        body: m.body,
        at: m.createdAt,
      };
      seededLast.set(c.id, c.last);
    }
    render();
  }
  function onTyping({
    conversationId,
    user,
  }: {
    conversationId: string;
    user: string;
  }) {
    if (!convs.has(conversationId)) return;
    const map = typing.get(conversationId) || new Map();
    clearTimeout(map.get(user));
    map.set(
      user,
      setTimeout(() => {
        map.delete(user);
        render();
      }, 5000),
    );
    typing.set(conversationId, map);
    render(); // nothing to save
  }
  function onRead({conversationId, user, readAt, deliveredAt}: any) {
    const c = convs.get(conversationId);
    if (!c) return;
    if (user === me) {
      if (readAt && (!c.readAt || new Date(readAt) > new Date(c.readAt)))
        c.readAt = readAt;
      if (new Date(readAt) >= new Date(c.last?.at || 0)) {
        c.unread = 0;
        c.mentioned = false;
      }
    } else if (c.kind === 'direct') {
      c.othersReadAt = readAt;
      c.othersDeliveredAt = deliveredAt;
    } else return void refreshConv(conversationId);
    bump();
  }
  function onCall(call: Call) {
    if (call.endedAt) liveCalls.delete(call.conversationId);
    else liveCalls.set(call.conversationId, call);
    callListeners.forEach(fn => fn(call));
    bump();
  }
  // Also opens a chat the phone doesn't have yet (a notification, a link): "gone" when it
  // doesn't exist or this person was never in it, "offline" when the server can't be reached.
  async function refreshConv(id: string): Promise<'ok' | 'gone' | 'offline'> {
    try {
      const {conversation} = await relay('conversations.get', {
        conversationId: id,
      });
      mergeConv(conversation);
      notePerson(conversation.peer);
      members.delete(id); // membership may have changed
      if (id === state.active) loadPins(id);
      bump();
      return 'ok';
    } catch (error) {
      return transient(error) ? 'offline' : 'gone'; // the next refresh catches up
    }
  }
  // A message from the change log or the stream. The panel's copy may come without the
  // translation this phone asked for: the one shown stays, unless the text was edited.
  function keepTranslation(m: Message): Message {
    if (m.translation) return m;
    const old = threads.get(m.conversationId)?.list.find(x => x.id === m.id);
    if (!old?.translation || (m.editedAt || null) !== (old.editedAt || null)) return m;
    return {...m, translation: old.translation};
  }
  // Chats whose row must be asked for again after a change (reload: and their messages, when
  // the phone holds them). One request per chat however many changes named it, and kept until
  // it worked, so a change that met no network is not lost.
  const convChanges = new Map<string, boolean>();
  // Failed tries in a row per chat (with a network): after CONV_TRIES the chat is left stale
  // (it loads again when opened) so one chat can't hold every catch-up on the same page.
  const convFailures = new Map<string, number>();
  function queueConv(id: string, reload: boolean) {
    convChanges.set(id, reload || !!convChanges.get(id));
  }
  // Whether every queued chat was reached. One run at a time: a run waits for the one before,
  // so "done" never counts a chat another run is still asking for.
  let convsRun: Promise<unknown> = Promise.resolve();
  function applyConvs(): Promise<boolean> {
    const run = convsRun.then(drainConvs);
    convsRun = run.catch(() => {});
    return run;
  }
  async function drainConvs() {
    const owed = [...convChanges];
    convChanges.clear();
    let gone = false;
    const done = await Promise.all(
      owed.map(async ([id, reload]) => {
        const result = await refreshConv(id);
        if (result === 'offline') {
          const tries = network ? (convFailures.get(id) || 0) + 1 : 0;
          if (tries < CONV_TRIES) {
            if (tries) convFailures.set(id, tries);
            queueConv(id, reload);
            return false;
          }
          // Given up for now: the chat loads again when opened; the next full catch-up
          // (at most an hour away) brings its row.
          convFailures.delete(id);
          staleAgain(id);
          return true;
        }
        convFailures.delete(id);
        // Removed from it, or it was deleted: a full catch-up takes it off the list (not
        // trusted from this answer alone, which a refused session gives too).
        if (result === 'gone') gone = true;
        else if (reload) await reloadThread(id);
        return true;
      }),
    );
    if (gone) {
      wantFull = true;
      resync();
    }
    return done.every(Boolean);
  }
  // A conversation change (members, a removal, a clear) can change which messages this person
  // sees: a chat the phone holds messages for asks for them again. The open one merges them in
  // where it is; the others take the latest page. When that doesn't work the chat is stale: it
  // loads again when opened.
  async function reloadThread(id: string) {
    const th = threads.get(id);
    if (!th?.loaded) return;
    const ok = id === state.active ? await refreshThread(id) : await loadMessages(id);
    if (!ok) staleAgain(id);
  }
  // Numbers from the stream held back while chats it named wait to be asked for (flushConvs):
  // the newest one is noted once they all were.
  let heldSeq: number | null = null;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  function streamSeq(seq?: number, queued = false) {
    if (heldSeq === null && !queued) return noteSeq(seq);
    if (typeof seq === 'number' && Number.isSafeInteger(seq))
      heldSeq = Math.max(heldSeq ?? 0, seq);
    else heldSeq = heldSeq ?? 0;
    flushSoon(FLUSH_AFTER);
  }
  // One short wait gathers a burst (a replay of many read receipts, say) into one request per chat.
  function flushSoon(ms: number) {
    if (flushTimer || closed) return;
    flushTimer = setTimeout(async () => {
      flushTimer = null;
      const upTo = heldSeq;
      if (await applyConvs()) {
        noteSeq(upTo ?? undefined);
        // Nothing was held back meanwhile: done. Otherwise the next round notes the rest.
        if (heldSeq === upTo && !convChanges.size) heldSeq = null;
        else flushSoon(FLUSH_AFTER);
      } else if (state.foreground) flushSoon(FLUSH_RETRY);
    }, ms);
  }
  // One change from the panel's log, in order.
  function applyChange(change: Change) {
    if (change.type === 'message') {
      const m = change.message;
      if (!m?.conversationId) return;
      // A chat new to this phone: its row comes from the panel (once), its messages when opened.
      if (!convs.has(m.conversationId)) queueConv(m.conversationId, false);
      else onMessage(keepTranslation(m));
    } else if (change.type === 'read') {
      const c = convs.get(change.conversationId);
      // Someone else read a group: its row is asked for once, not once per receipt.
      if (c && change.user !== me && c.kind !== 'direct') queueConv(c.id, false);
      else onRead(change);
    } else if (change.type === 'conversation' && change.conversationId)
      // A message deleted for me elsewhere: only the row is asked for (its preview may change).
      queueConv(change.conversationId, !hideHere(change.conversationId, change.hidden));
  }
  // A message deleted for me on another device: off the screen and out of what the phone saved,
  // and kept out if an edit or reaction to it comes later. False when the change names none.
  function hideHere(conversationId: string, h?: Hidden) {
    if (!h?.id || typeof h.createdAt !== 'string') return false;
    hidden.add(h.id);
    const th = threads.get(conversationId);
    if (th) th.list = th.list.filter(x => x.id !== h.id);
    chatCache.unsave(conversationId, {id: h.id, conversationId, createdAt: h.createdAt} as Message);
    refreshPinned({id: h.id, conversationId, deleted: true} as Message);
    bump();
    return true;
  }
  let deliveredTimer: ReturnType<typeof setTimeout> | null = null;
  function delivered() {
    if (deliveredTimer) return;
    deliveredTimer = setTimeout(() => {
      deliveredTimer = null;
      relay('messages.delivered').catch(() => {});
    }, 1500);
  }
  // One short wait per chat before telling the server: reading chats quickly one after
  // another must send every one of them, not only the last.
  const readTimers = new Map<string, ReturnType<typeof setTimeout>>();
  function markRead(id: string) {
    const c = convs.get(id);
    if (!c || !state.foreground || thread(id).newer) return;
    c.unread = 0;
    c.mentioned = false;
    c.markedUnread = false;
    // Read up to the newest message (the server's time): the next "unread" starts after it.
    if (c.last?.at && (!c.readAt || new Date(c.last.at) > new Date(c.readAt)))
      c.readAt = c.last.at;
    clearTimeout(readTimers.get(id));
    readTimers.set(
      id,
      setTimeout(() => {
        readTimers.delete(id);
        relay('messages.read', {conversationId: id}).catch(() => {});
      }, 400),
    );
    bump();
  }

  // "Mark as read" from the chat list: everything in it is read now (the chat isn't open).
  function markChatRead(id: string) {
    const c = convs.get(id);
    if (!c) return;
    c.unread = 0;
    c.mentioned = false;
    c.markedUnread = false;
    if (c.last?.at) c.readAt = c.last.at;
    bump();
    relay('messages.read', {conversationId: id}).catch(() => refreshConv(id));
  }

  // ---------- live stream ----------
  // Ends the current stream on purpose. Its listeners go first: react-native-sse's close()
  // fires 'close' synchronously, and the stream's own drop handler would take that for a
  // lost connection and queue a reconnect, which replaced the next, healthy stream the
  // same way: a new stream every 1-2 s, forever.
  function endStream(why = 'replaced') {
    const s = stream;
    if (s) lastEnd = why;
    stream = null;
    if (healthy) clearTimeout(healthy);
    healthy = null;
    stopWatching();
    if (!s) return;
    s.removeAllEventListeners();
    s.close();
  }
  // Whether the stream still works. react-native-sse passes everything the panel writes to
  // its _handleEvent, the heartbeat comments included (it dispatches no event for a comment),
  // so that is where the stream is heard; nothing heard for STALE_AFTER: it is replaced.
  // Should a later react-native-sse not have _handleEvent, a catch-up every CHECK_EVERY
  // while the app is open stands in (and a failed one replaces the stream).
  function watch(source: EventSource<any>) {
    stopWatching();
    heardAt = Date.now();
    const s = source as any;
    const hears = typeof s._handleEvent === 'function';
    if (hears) {
      const handle = s._handleEvent;
      s._handleEvent = function (this: unknown, response: string) {
        if (stream === source) heardAt = Date.now();
        return handle.call(this, response);
      };
    }
    let checkedAt = Date.now();
    watchdog = setInterval(() => {
      if (stream !== source || !state.foreground || closed) return;
      const silent = Date.now() - heardAt > STALE_AFTER;
      if (hears ? silent : !streamUp && silent) return stale('silent');
      if (!hears && streamUp && Date.now() - checkedAt >= CHECK_EVERY) {
        checkedAt = Date.now();
        resync().then(ok => {
          if (!ok && stream === source) stale('check-failed');
        });
      }
    }, WATCH_EVERY);
  }
  function stopWatching() {
    if (watchdog) clearInterval(watchdog);
    watchdog = null;
  }
  // The stream looks open but nothing arrives: "Connecting…" at once, a catch-up for what
  // may have been missed, and a new stream (as after a drop, so a stream that keeps going
  // silent backs off too).
  function stale(why: string) {
    endStream(why);
    streamUp = false;
    state.recovering = true;
    if (grace) clearTimeout(grace);
    grace = null;
    setConnection();
    reconnectLater();
    resync();
  }
  let attempt = 0;
  let lastEnd = 'start';
  // The last stream ticket and when it came. Dropped when a stream opened with it never
  // answered (an expired or refused ticket is never tried twice).
  let ticket: {url: string; at: number} | null = null;
  async function streamTicket(fresh = false) {
    if (!fresh && ticket && Date.now() - ticket.at < TICKET_FRESH) return ticket.url;
    const at = Date.now();
    const url = (await relay<{url: string}>('stream.ticket')).url;
    ticket = {url, at};
    return url;
  }
  async function connect() {
    if (closed || !state.foreground) return;
    // Only the latest connect opens a stream; a reconnect still waiting is not needed.
    const mine = ++attempt;
    if (retry) clearTimeout(retry);
    retry = null;
    endStream();
    let url: string;
    try {
      url = await streamTicket();
      // Why the last stream ended, for the proxy log (the panel ignores it).
      url += `${url.includes('?') ? '&' : '?'}why=${encodeURIComponent(lastEnd)}`;
    } catch {
      if (mine === attempt) reconnectLater();
      return;
    }
    if (closed || !state.foreground || mine !== attempt) return;
    // Resuming: the panel first replays the changes after the last one applied here, then
    // says "ready" (or "reset" when it can't). Without a number the stream starts live.
    const resumed = lastSeq > 0;
    if (resumed) url += `&after=${lastSeq}`;
    const source = new EventSource<
      | 'ready'
      | 'message'
      | 'typing'
      | 'read'
      | 'conversation'
      | 'call'
      | 'reconnect'
      | 'reset'
    >(url, {
      pollingInterval: 0, // tickets expire: reconnect with a fresh one instead
      timeoutBeforeConnection: 0,
    });
    stream = source;
    let answered = false;
    watch(source);
    const data = (e: any) => {
      try {
        return JSON.parse(e.data || '{}');
      } catch {
        return {};
      }
    };
    source.addEventListener('ready', () => {
      answered = true;
      // Healthy only once it has stayed up a while: a stream that drops right after
      // "ready" must back off (up to 30 s), not retry every second or two forever.
      if (healthy) clearTimeout(healthy);
      healthy = setTimeout(() => {
        healthy = null;
        if (stream === source) failures = 0;
      }, HEALTHY_AFTER);
      if (grace) clearTimeout(grace);
      grace = null;
      heardAt = Date.now();
      streamUp = true;
      setConnection();
      stopPolling();
      polls = 0;
      if (resumed) {
        // What this stream missed came before "ready": nothing to recover, no "Syncing
        // messages". A quiet look at the change log (usually empty) and at live calls (they
        // aren't numbered) stands in for the full catch-up.
        state.recovering = false;
        resync(true);
      } else resync();
      kick(true); // the server is reachable: send what's waiting
    });
    // Numbered changes (seq) count as applied once handled; typing and calls have no number.
    // Chats they name are asked for together a moment later (streamSeq), and the number moves
    // on only once that worked.
    source.addEventListener('message', e => {
      const d = data(e);
      const m: Message | undefined = d.message;
      if (m?.conversationId && !convs.has(m.conversationId)) {
        // A chat new to this phone: its row (with its last message) comes from the panel.
        queueConv(m.conversationId, false);
        return streamSeq(d.seq, true);
      }
      if (m) onMessage(keepTranslation(m));
      streamSeq(d.seq);
    });
    source.addEventListener('typing', e => onTyping(data(e)));
    source.addEventListener('read', e => {
      const d = data(e);
      const c = convs.get(d.conversationId);
      // Someone else read a group: its row is asked for once for the whole burst.
      if (c && d.user !== me && c.kind !== 'direct') {
        queueConv(c.id, false);
        return streamSeq(d.seq, true);
      }
      onRead(d);
      streamSeq(d.seq);
    });
    source.addEventListener('conversation', e => {
      const d = data(e);
      if (!d.conversationId) return streamSeq(d.seq);
      queueConv(d.conversationId, !hideHere(d.conversationId, d.hidden));
      streamSeq(d.seq, true);
    });
    // The panel can't replay from the number given on the stream: more than it replays at
    // once (after a long time away, say), or its log can't. This stream ends (its live numbers
    // would pass what is missing), the exact catch-up runs from lastSeq (it goes much further),
    // and a new stream resumes from where that got to. Only changes.since itself saying reset,
    // or refusing, runs the full catch-up that drops saved history; a catch-up that fails
    // tries again as after a drop.
    source.addEventListener('reset', () => {
      if (stream !== source) return;
      endStream('reset');
      streamUp = false;
      state.recovering = true;
      if (!grace)
        grace = setTimeout(() => {
          grace = null;
          setConnection();
        }, QUIET_RECONNECT);
      const from = lastSeq;
      resync().then(caught => {
        if (closed || !state.foreground || mine !== attempt) return;
        // Caught up (or moved on): resume after the newest applied. Otherwise, later.
        if (caught && (sinceDone || lastSeq !== from)) connect();
        else reconnectLater();
      });
    });
    source.addEventListener('call', e => {
      const call = data(e).call;
      if (!call) return;
      callEvents.set(call.id, Date.now());
      onCall(call);
    });
    const drop = (e?: {type?: string; xhrStatus?: number}) => {
      if (stream !== source) return;
      lastEnd = `${e?.type || 'drop'}${e?.xhrStatus != null ? `-${e.xhrStatus}` : ''}`;
      if (!answered) ticket = null;
      source.removeAllEventListeners();
      source.close();
      stream = null;
      stopWatching();
      streamUp = false;
      state.recovering = true;
      if (healthy) clearTimeout(healthy);
      healthy = null;
      // A short blip reconnects quietly; "Connecting…" shows only if it lasts.
      if (!grace)
        grace = setTimeout(() => {
          grace = null;
          setConnection();
        }, QUIET_RECONNECT);
      reconnectLater();
    };
    source.addEventListener('reconnect', drop);
    source.addEventListener('error', drop);
    source.addEventListener('close', drop);
  }
  function reconnectLater() {
    failures += 1;
    if (failures >= 3) startPolling();
    if (retry) clearTimeout(retry);
    // 1 s, then 5, 10, 20, 40 and 60 s at most (RECONNECT_STEPS), with jitter.
    retry = setTimeout(connect, stepDelay(RECONNECT_STEPS, failures - 1));
  }
  // While the live stream keeps failing, catch-ups bring new messages: 5 s apart, then 10,
  // 20, 40 and 60 s at most (POLL_STEPS), only while the app is open. The network coming
  // back or changing, or the app reopening, starts again at 5 s.
  function startPolling() {
    if (poll || closed || !state.foreground) return;
    poll = setTimeout(() => {
      poll = null;
      if (closed || !state.foreground || streamUp) return;
      polls += 1;
      resync();
      startPolling();
    }, stepDelay(POLL_STEPS, polls));
  }
  function stopPolling() {
    if (poll) clearTimeout(poll);
    poll = null;
  }
  // Starts over: the network came back or changed, or the app reopened.
  function resetBackoff() {
    failures = 0;
    polls = 0;
    stopPolling();
  }
  // Whether the catch-up reached the server.
  let resyncing: Promise<boolean> | null = null;
  // The panel said its log can't bring this phone up to date: the next catch-up is the full
  // one, and lastSeq starts again from its number.
  let needFull = false;
  // A full catch-up without a reset is wanted (a chat came back gone, the hourly check).
  let wantFull = false;
  // Whether the last exact catch-up reached the panel's newest change (not stopped at
  // CHANGE_PAGES, not fallen back to the full one).
  let sinceDone = false;
  // When an older ERP relay refused changes.since: full catch-ups only, for SINCE_RETRY.
  let sinceRefusedAt = 0;
  const sinceRefused = () => !!sinceRefusedAt && Date.now() - sinceRefusedAt < SINCE_RETRY;
  // changes.since failing on the panel's side (relayed), in a row with a network, and when the
  // first of them was: cleared by any answer.
  let relayedFails = 0;
  let relayedFirstAt = 0;
  // With a change number, only what changed after it (catchUpSince); without one, or when
  // the panel can't answer that way, the full catch-up. quiet: no "Syncing messages".
  function resync(quiet = false): Promise<boolean> {
    // One catch-up at a time; a second request joins the one running (or, when a full one is
    // owed, follows it).
    if (resyncing)
      return needFull || wantFull ? resyncing.then(() => resync(quiet)) : resyncing;
    const full = needFull || wantFull || lastSeq <= 0 || sinceRefused();
    const reset = needFull;
    // A full catch-up while exact changes work (the hourly check, a chat that came back gone):
    // every change was applied, so the saved history holds. Any other full catch-up skips
    // changes, and saved history can't be trusted past what the panel gives again.
    const verified = !needFull && lastSeq > 0 && !sinceRefused();
    needFull = false;
    wantFull = false;
    if (full || !quiet) {
      state.syncing = true;
      render();
    }
    resyncing = (full ? catchUp(reset, verified) : catchUpSince()).finally(() => {
      resyncing = null;
      state.syncing = false;
      state.recovering = false;
      bump();
      // Stream numbers held back for chats this may have reached: note them now.
      if (heldSeq !== null) flushSoon(0);
    });
    return resyncing;
  }
  // The exact catch-up: the panel's changes after lastSeq, page after page, applied as the
  // live stream would have (messages in every chat, not only the open one; read receipts;
  // chats that changed). Falls back to the full catch-up when the panel says reset or can't
  // answer.
  async function catchUpSince(): Promise<boolean> {
    let after = lastSeq;
    sinceDone = false;
    try {
      for (let pages = 0; pages < CHANGE_PAGES; pages++) {
        let page: ChangesPage;
        try {
          page = await relay<ChangesPage>('changes.since', {after});
        } catch (error) {
          // No network, a timeout, the panel busy: the next catch-up tries again from lastSeq
          // (and the stream resumes from it). Only a refusal means the full catch-up, and the
          // panel failing again and again (RELAYED_TRIES, RELAYED_FOR) counts as one.
          if (relayedServerError(error)) {
            if (!network) return false;
            relayedFails += 1;
            if (!relayedFirstAt) relayedFirstAt = Date.now();
            if (relayedFails < RELAYED_TRIES && Date.now() - relayedFirstAt < RELAYED_FOR)
              return false;
          } else if (transient(error)) return false;
          relayedFails = 0;
          relayedFirstAt = 0;
          // Full catch-ups only for a while, once this one worked: one that failed (the panel
          // down) leaves the next catch-up asking for changes again.
          const caught = await catchUp();
          if (caught) sinceRefusedAt = Date.now();
          return caught;
        }
        relayedFails = 0;
        relayedFirstAt = 0;
        if (!page || page.reset || !Array.isArray(page.changes)) {
          const caught = await catchUp(!!page?.reset);
          if (caught && !page?.reset) sinceRefusedAt = Date.now(); // not an answer this app knows
          return caught;
        }
        for (const change of page.changes) applyChange(change);
        // The page counts as applied once the chats it changed were reached too.
        if (!(await applyConvs())) return false;
        noteSeq(page.last);
        bump();
        if (!page.more) {
          sinceDone = true; // every change up to the panel's newest is applied
          break;
        }
        if (!(page.last > after)) break;
        after = page.last;
      }
      if (state.limits.callsEnabled) await syncCalls();
      return true;
    } catch {
      return false; // next tick
    }
  }
  // The full catch-up: the whole chat list; chats not open load again when opened. reset: the
  // number held is no good (the panel said so); this one's number replaces it. verified: every
  // change up to now was applied (exact changes work), so the saved history stays.
  async function catchUp(reset = false, verified = false) {
    state.syncing = true;
    render();
    if (reset) lastSeq = 0;
    try {
      // Changes were skipped (a reset, changes.since refused or not there, no number): saved
      // history may hold edits and deletions never heard of. Each chat keeps only what the
      // panel gives it from now on. Before the list is asked for, so no save can stamp the
      // saved chats as whole if the list fails and the app stops.
      if (!verified) await chatCache.reset();
      // Chats owed a fresh look are covered by the list (and the open chat's refresh).
      const owed = [...convChanges.keys()];
      const {conversations, seq} = await relay<{
        conversations: Conversation[];
        seq?: number;
      }>('conversations.list');
      for (const id of owed) convChanges.delete(id);
      const seen = new Set<string>();
      for (const c of conversations) {
        seen.add(c.id);
        mergeConv(c);
      }
      for (const id of [...convs.keys()])
        if (!seen.has(id)) {
          convs.delete(id);
          threads.delete(id); // and its messages
        }
      // Chats not open load again when opened. After a verified catch-up (every change was
      // applied) a chat whose newest message is the one its row names is whole as it is: it
      // stays saved as messages come (a busy chat reopened later then still overlaps them).
      for (const [id, th] of threads)
        if (id !== state.active && (!verified || newestId(th) !== convs.get(id)?.last?.id))
          staleAgain(id);
      // The open chat: edits, reactions and deletions made while the connection was down. When
      // changes were skipped and it can't be reloaded, its list may miss some: stale.
      const active = state.active;
      if (active && !(await refreshThread(active)) && !verified) staleAgain(active);
      if (state.active) loadPins(state.active);
      if (state.limits.callsEnabled) await syncCalls();
      noteSeq(seq);
      bump();
      return true;
    } catch {
      if (reset) needFull = true; // still owed
      return false; // next tick
    }
  }
  // Calls aren't in the change log: the ones live now, from the panel.
  async function syncCalls() {
    const asked = Date.now();
    const {calls} = await relay<{calls: Call[]}>('calls.live');
    // Live events that arrived while this was on its way are newer: keep them.
    const newer = (id: string) => (callEvents.get(id) || 0) >= asked;
    const now = new Set(calls.map(c => c.conversationId));
    for (const [conversationId, call] of [...liveCalls])
      if (!now.has(conversationId) && !newer(call.id))
        onCall({...call, endedAt: new Date().toISOString()});
    calls.filter(c => !newer(c.id)).forEach(onCall);
  }
  // In the background the stream closes, so the panel sends push notifications instead.
  const appState = AppState.addEventListener('change', next => {
    // iPhone: "inactive" is a moment between (Control Centre, the app switcher, a call
    // banner); the app is still there. Leaving for real is "background".
    if (next === 'inactive') return;
    const foreground = next === 'active';
    if (foreground === state.foreground) return;
    state.foreground = foreground;
    if (foreground) {
      resetBackoff();
      connect();
      // What came while the app was away, without waiting for the live stream to answer
      // first (the stream's own catch-up then covers the moments in between).
      if (state.ready) resync();
      if (state.ready && !state.cached) loadDirectory(); // only when the saved copy is old
      if (!state.agent) loadAgent();
      delivered();
      if (state.active) markRead(state.active);
      // Back after hours away: the open chat's photos and files get working links.
      if (state.active) refreshLinks(state.active);
    } else {
      flushSave();
      endStream('background');
      // Only failures in a row while open and online count (catchUpSince).
      relayedFails = 0;
      relayedFirstAt = 0;
      // A ticket for coming back: the stream then opens without asking for one first.
      if (state.ready && (!ticket || Date.now() - ticket.at > 30_000))
        streamTicket(true).catch(() => {});
      if (grace) clearTimeout(grace);
      grace = null;
      streamUp = false;
      setConnection();
      stopPolling();
      if (retry) clearTimeout(retry);
    }
  });
  // The phone's network went away, came back or changed (Wi-Fi to mobile data, airplane
  // mode). A change leaves the old stream hanging on the network that went away, looking
  // open while nothing arrives: a new stream and a catch-up at once, "Connecting…" meanwhile.
  let networkType: string | null = null; // null until NetInfo first answers
  const netinfo = NetInfo.addEventListener(info => {
    const up = info.isConnected !== false && info.isInternetReachable !== false;
    const type = String(info.type ?? 'unknown');
    const switched = up && network && networkType !== null && type !== networkType;
    if (up) networkType = type;
    if (up === network && !switched) return;
    network = up;
    if (!up) {
      // Only failures in a row while online count (catchUpSince).
      relayedFails = 0;
      relayedFirstAt = 0;
    }
    setConnection();
    if (up && state.foreground) {
      resetBackoff();
      if (!state.ready || state.cached) start();
      else {
        endStream('network');
        streamUp = false;
        state.recovering = true;
        if (grace) clearTimeout(grace);
        grace = null;
        setConnection();
        connect();
        resync();
        if (!state.agent) loadAgent();
      }
      kick(true);
    }
  });
  // Now and then, compare everything with the server in case an event was missed.
  // About hourly it is the full catch-up, a backstop for anything the change log can't say.
  let reconciles = 0;
  const reconcile = setInterval(() => {
    if (!state.foreground || !streamUp) return;
    if (++reconciles % FULL_EVERY === 0) wantFull = true;
    resync();
  }, 5 * 60_000);

  // ---------- actions ----------
  let restored = false;
  // False while the chat list from the phone shows but each chat's saved messages are still
  // being read (restore): nothing is saved meanwhile.
  let messagesBack = true;
  let bootTry = 0;
  let booting = false;
  let bootTimer: ReturnType<typeof setTimeout> | null = null;
  // What the phone saved, in two steps so the chat list shows at once: first the chat list
  // (one record) with the names, drafts and the outgoing queue; then each chat's newest saved
  // messages (a record per chat, which takes longer with many chats). Nothing waits for the
  // network: boot asks the server only once both are done.
  async function restore() {
    if (restored) return;
    restored = true;
    let listed: (list: SavedList | null) => void = () => {};
    const listRead = new Promise<SavedList | null>(resolve => {
      listed = resolve;
    });
    const cacheRead = chatCache.load(list => listed(list));
    // No chat list on the phone (or none readable): known once the load is over.
    cacheRead.then(
      () => listed(null),
      () => listed(null),
    );
    const [list, saved, queued, blockedList, , seq] = await Promise.all([
      listRead,
      loadDrafts(me),
      loadOutbox(me),
      loadBlocked(me),
      restoreLists(),
      loadSeq(me),
    ]);
    if (closed) return;
    savedSeq = seq;
    if (seq > lastSeq) lastSeq = seq;
    for (const user of blockedList) blocked.add(user);
    for (const [id, text] of Object.entries(saved))
      if (text) drafts.set(id, text);
    // Before anything shows, so a message written as soon as the list is there joins the queue.
    outbox = queued;
    let shown = false;
    if (list && !state.ready) {
      for (const p of list.people)
        if (!people.has(p.user)) people.set(p.user, p);
      for (const c of list.conversations) mergeConv(c, false);
      state.cached = true;
      state.ready = true;
      shown = true;
      messagesBack = false;
    }
    state.savedChecked = true;
    render();
    const cache = await cacheRead.catch(() => null);
    if (closed) return;
    if (cache && shown) {
      for (const [id, savedList] of cache.threads) {
        const th = thread(id);
        if (!th.loaded) {
          // Anything put in the chat while its messages were being read (a message seeded from
          // a notification, one sent) stays, after the saved ones it isn't among. A seeded one
          // older than the saved messages goes, as place() leaves it out of a chat with more
          // history above (it would sit above a gap).
          const first = savedList.find(x => !x.pending && !x.failed);
          const added = th.list.filter(
            m =>
              !savedList.some(
                x => x.id === m.id || (!!m.clientId && x.clientId === m.clientId && x.sender === m.sender),
              ) &&
              !(m.seeded && first && new Date(m.createdAt) < new Date(first.createdAt)),
          );
          th.list = added.length ? [...savedList, ...added].sort(byTime) : savedList;
          th.loaded = true;
          th.stale = true;
          th.more = true;
          if (seq > 0 && (cache.upTo.get(id) || 0) >= seq) restoredWhole.add(id);
        }
      }
    }
    messagesBack = true;
    for (const item of outbox) upsert(localOf(item));
    placeWaiting(false);
    render();
  }
  async function start() {
    if (booting) return;
    booting = true;
    if (bootTimer) clearTimeout(bootTimer);
    try {
      await boot();
    } finally {
      booting = false;
    }
  }
  async function boot() {
    stickers.load();
    await restore();
    if (closed) return;
    let resumeFrom = 0;
    let bootSeq: number | undefined;
    try {
      const boot = await relay('bootstrap');
      // Signed out while it was on its way: nothing of it may land (another person may sign in next).
      if (closed) return;
      state.me = boot.me;
      state.limits = {
        ...DEFAULT_LIMITS,
        ...boot.limits,
        translation: !!boot.translation,
        callsEnabled: !!boot.callsEnabled,
        waveEnabled: !!boot.waveEnabled,
        waveLinks:
          boot.waveLinks && typeof boot.waveLinks === 'object' ? boot.waveLinks : {},
        travelApprover: !!boot.travelApprover,
        canCreateGroups: !!boot.canCreateGroups,
        canBroadcast: !!boot.canBroadcast,
        assistantCommands: commandsFrom(boot.assistantCommands),
      };
      state.androidApp = boot.androidApp ?? null;
      state.generalRequests = readGeneralRequests(boot.generalRequests);
      state.itTickets = readItTickets(boot.itTickets);
      state.statements = readStatements(boot.statements);
      state.dmForms = readDmForms(boot.dmForms);
      state.bots = readBots(boot.bots);
      setErrorReportUrl(boot.errorReport);
      // "Waiting for me" and the ready-made Reject reasons (an older panel sends neither).
      setPendingSource(boot.pendingApprovals, boot.rejectReasons, me);
      setCompanyStickers(boot.companyStickers);
      // This person's feature flags (src/flags): who sees the staff-only pages in the sidebar, among others.
      setFlags(me, boot.flags);
      people.set(me, {...boot.me});
      const seen = new Set<string>();
      for (const c of boot.conversations) {
        seen.add(c.id);
        mergeConv(c);
      }
      // Chats the phone remembered that are gone (left, removed) leave the list.
      for (const id of [...convs.keys()])
        if (!seen.has(id)) {
          convs.delete(id);
          threads.delete(id); // and its messages
        }
      for (const [id, th] of threads) if (id !== state.active) th.stale = true;
      if (state.active) loadMessages(state.active);
      for (const call of boot.calls || []) onCall(call);
      syncBlockedCalls(blockedChats());
      state.ready = true;
      state.cached = false;
      state.error = '';
      placeWaiting(true);
      bootTry = 0;
      // The panel's newest change number when the chat list was read. With a number saved on
      // the phone, the changes after that one are applied first (below): edits and deletions
      // made while the app was closed reach the saved history instead of being skipped.
      // Without one, the stream resumes after the panel's number.
      resumeFrom = lastSeq;
      bootSeq = boot.seq;
      if (!resumeFrom) {
        noteSeq(boot.seq);
        // No number saved (an older panel, or none yet): what changed while the app was closed
        // can't be known, so saved history keeps only what the panel gives again.
        chatCache.reset();
      }
      bump();
    } catch (error: any) {
      state.error = error.message;
      bump();
      // Keep trying by itself; the saved chats stay on screen meanwhile.
      if (!closed && transient(error))
        bootTimer = setTimeout(start, backoff(bootTry++));
      return;
    }
    loadDirectory();
    loadAgent();
    kick(true);
    // The exact catch-up from the saved number (changes.since; a reset or a refusal falls back
    // to the full one, as always). Only once it worked does the panel's number count; if it
    // didn't, the stream resumes from the saved number and replays what was missed.
    if (resumeFrom > 0) {
      const caught = await resync(true);
      if (closed) return;
      if (caught && sinceDone) {
        // Every change since the saved number is applied: the panel's number counts, and the
        // chats restored from the phone whose saved copy was whole up to that number (and not
        // made stale again meanwhile) are whole now, so they are saved again as messages come.
        noteSeq(bootSeq);
        for (const id of restoredWhole) {
          const th = threads.get(id);
          if (th?.loaded && th.stale) th.stale = false;
        }
        bump();
      }
    }
    restoredWhole.clear();
    connect();
  }
  // The CEO can talk to the CEO agent in the Durar Assistant chat. ERP and the panel decide
  // who may; for everyone else this changes nothing.
  async function loadAgent() {
    try {
      if (!(await agentAvailable()) || closed) return;
      const opened = await openAgent();
      state.agent = opened;
      if (!convs.has(opened.conversationId)) await refreshConv(opened.conversationId);
      bump();
      kick(true);
    } catch {
      /* the chat stays a normal Messenger chat until the next start */
    }
  }
  // The whole staff directory: asked for only when the phone's copy is older than 2 hours
  // (10 minutes when someone is looking for a colleague: New chat), or always with force
  // (pull to refresh, someone unknown). The saved copy shows meanwhile.
  // The panel's directory operation has no "changed since": it is the full list each time.
  let directoryAt = 0; // when the phone's copy came from the server (ms)
  let directoryLoading: Promise<void> | null = null;
  function loadDirectory(force = false, maxAge = DIRECTORY_FRESH): Promise<void> {
    if (directoryLoading) return directoryLoading;
    if (!force && Date.now() - directoryAt < maxAge) return Promise.resolve();
    directoryLoading = (async () => {
      try {
        const {people: list} = await relay<{people: Person[]}>('directory');
        if (closed) return;
        for (const p of list) people.set(p.user, p);
        directoryAt = Date.now();
        saveDirectoryCache(me, list, directoryAt);
        bump();
      } catch {
        /* the list still works with the people already known */
      } finally {
        directoryLoading = null;
      }
    })();
    return directoryLoading;
  }
  // Someone not in the phone's directory (a new colleague): the directory is asked for again,
  // at most every 5 minutes and once for each such person.
  const unknownAsked = new Set<string>();
  let unknownAt = 0;
  function notePerson(user?: string | null) {
    if (!user || user === me || user === ASSISTANT || people.has(user) || unknownAsked.has(user))
      return;
    if (!state.ready || state.cached || Date.now() - unknownAt < DIRECTORY_UNKNOWN) return;
    unknownAsked.add(user);
    unknownAt = Date.now();
    loadDirectory(true);
  }
  async function loadMessages(id: string, mode: Mode = 'latest') {
    const th = thread(id);
    if (th.loading) return false;
    th.loading = true;
    th.loadingOlder = mode === 'older';
    const settled = th.list.filter(m => !m.pending && !m.failed);
    const edge =
      mode === 'older'
        ? settled[0]
        : mode === 'newer'
        ? settled[settled.length - 1]
        : null;
    const cursor = edge && {
      at: edge.cursor || new Date(edge.createdAt).toISOString(),
      id: edge.id,
    };
    bump();
    try {
      // Scrolling back: what the phone saved comes first; the server only once it has nothing
      // older. The list stays at its live end (as with a page from the server).
      if (mode === 'older' && edge) {
        const shown = new Set(th.list.map(m => m.id));
        const saved = (await chatCache.loadOlder(id, edge.id, edge.createdAt)).filter(
          m => !hidden.has(m.id) && !shown.has(m.id),
        );
        if (saved.length && threads.get(id) === th) {
          th.list = saved.concat(th.list).sort(byTime);
          th.more = true;
          return true;
        }
      }
      // A message found on the phone (a saved search hit) opens from the phone's copy first:
      // a window of older history (never saved as the live list), also offline. The server's
      // page then adds to it when it answers.
      let fromPhone = false;
      // With the message's time only its chunk is read; without it the phone is read only
      // offline (every chunk may be), online the server is asked at once.
      if (
        typeof mode === 'object' &&
        'around' in mode &&
        (mode.at || state.connection !== 'online')
      ) {
        const saved = (await chatCache.around(id, mode.around, mode.at)).filter(
          m => !hidden.has(m.id),
        );
        if (saved.length && threads.get(id) === th) {
          th.list = saved;
          th.gen = (th.gen || 0) + 1;
          th.more = true;
          th.newer = true;
          th.loaded = true;
          fromPhone = true;
          bump();
        }
      }
      const result = await relay('messages.list', {
        conversationId: id,
        ...(mode === 'older' && cursor ? {before: cursor} : {}),
        ...(mode === 'newer' && cursor ? {after: cursor} : {}),
        ...(typeof mode === 'object' && 'around' in mode ? {around: mode.around} : {}),
        ...(typeof mode === 'object' && 'after' in mode
          ? {after: {at: mode.after, id: LAST_ID}}
          : {}),
      });
      mergePeople(result.people);
      if (result.conversation) mergeConv(result.conversation);
      // Nothing was sent after that moment: what is loaded stays, not an empty chat.
      if (typeof mode === 'object' && 'after' in mode && !result.messages.length && th.list.length)
        return true;
      if (fromPhone) {
        result.messages.forEach(upsert);
        // The phone may hold older chunks than its window: scrolling back reaches them.
        th.more = true;
        th.newer = !!result.newer;
      } else if (mode === 'older' || mode === 'newer') {
        result.messages.forEach(upsert);
        if (mode === 'older') th.more = result.more;
        else th.newer = result.newer;
      } else {
        th.list = result.messages;
        th.gen = (th.gen || 0) + 1;
        if (mode === 'latest') showQueued(id);
        th.more = result.more;
        th.newer = !!result.newer;
        th.stale = false; // only a list the panel replaced is up to date (and saved again)
      }
      th.loaded = true;
      return true;
    } catch (error: any) {
      // The phone's window is shown already: offline, that is the answer.
      if (typeof mode === 'object' && 'around' in mode && th.newer && th.list.some(m => m.id === mode.around))
        return true;
      state.error = error.message;
      return false;
    } finally {
      th.loading = false;
      th.loadingOlder = false;
      bump();
    }
  }
  // At the live end, messages still in the outgoing queue show after the rest (also when a
  // window of older history had left them out).
  function showQueued(id: string) {
    for (const item of outbox)
      if (
        item.conversationId === id &&
        !thread(id).list.some(m => m.clientId === item.clientId && m.sender === me)
      )
        upsert(localOf(item));
  }
  // Opens a chat at its first unread message when the latest page doesn't reach it: the
  // page that starts right after the read position, then one page before it to read into.
  async function loadUnread(id: string, readAt: string) {
    if (await loadMessages(id, {after: readAt})) await loadMessages(id, 'older');
  }
  // "Go to a date": the first message from a moment (a day's midnight) on, with the history
  // around it loaded. 'none': nothing was sent since; null: it couldn't be loaded (offline).
  // What is loaded is enough when it reaches back past that moment, so it also works offline.
  async function loadDay(id: string, from: number): Promise<Message | 'none' | null> {
    const settled = () => thread(id).list.filter(m => !m.pending && !m.failed);
    const first = () => settled().find(m => +new Date(m.createdAt) >= from);
    const th = thread(id);
    const start = settled()[0];
    if (start && (!th.more || +new Date(start.createdAt) < from)) {
      const hit = first();
      if (hit) return hit;
      if (!th.newer && !th.stale) return 'none';
    }
    // A page may be loading (scrolling): this waits for it.
    for (let i = 0; th.loading && i < 50; i++) await new Promise(done => setTimeout(done, 100));
    if (!(await loadMessages(id, {after: new Date(from - 1).toISOString()}))) return null;
    const hit = first();
    if (!hit) return 'none';
    await loadMessages(id, 'older'); // what came just before it, to read up into
    return hit;
  }
  // Puts a page fresh from the server into the loaded thread by id: changed messages are
  // replaced, new ones added, and loaded ones strictly inside the page's time range that the
  // server no longer returns (deleted or cleared for me) taken out. Unsent messages and the
  // pages outside the range stay as they are, so the scroll position doesn't move.
  function mergePage(id: string, messages: Message[], from: number, to: number) {
    const th = thread(id);
    const fresh = new Set(messages.map(m => m.id));
    th.list = th.list.filter(m => {
      const at = +new Date(m.createdAt);
      return m.pending || m.failed || fresh.has(m.id) || at <= from || at >= to;
    });
    messages.filter(m => !hidden.has(m.id)).forEach(upsert);
  }
  const cursorOf = (m: Message) => ({
    at: m.cursor || new Date(m.createdAt).toISOString(),
    id: m.id,
  });
  // After the live connection was down, the open chat catches up with what changed meanwhile
  // (edits, reactions, deletions, polls), not only with new messages. The latest page is
  // fetched again and merged by id. Pages loaded further up, or a window of older history,
  // are fetched again too, at most once a minute and a few pages at most (polling runs every
  // 5 seconds while the live connection is failing).
  async function refreshThread(id: string): Promise<boolean> {
    const th = thread(id);
    if (th.loading) return false;
    const settled = () => th.list.filter(m => !m.pending && !m.failed);
    if (!th.loaded || th.stale || !settled().length) return loadMessages(id);
    const gen = th.gen;
    const moved = () => threads.get(id) !== th || th.gen !== gen || th.loading;
    try {
      let stop = Infinity; // where the latest page starts
      if (!th.newer) {
        const page = await relay('messages.list', {conversationId: id});
        if (moved() || th.newer) return true;
        mergePeople(page.people);
        if (page.conversation) mergeConv(page.conversation);
        const known = settled();
        const first: Message | undefined = page.messages[0];
        stop = page.more && first ? +new Date(first.createdAt) : -Infinity;
        if (first && known.length && stop > +new Date(known[known.length - 1].createdAt)) {
          // More than a page came meanwhile. Reading further up: they wait behind "jump to
          // latest", as new messages do there. At the bottom: the latest page replaces the list.
          if (state.active === id && !state.nearBottom) th.newer = true;
          else {
            th.list = [];
            th.gen = (th.gen || 0) + 1;
            th.more = true;
            mergePage(id, page.messages, -Infinity, Infinity);
            showQueued(id);
          }
          bump();
          return true;
        }
        mergePage(id, page.messages, stop, Infinity);
        bump();
      }
      if (Date.now() - (th.checkedAt || 0) < 60_000) return true;
      th.checkedAt = Date.now();
      const known = settled().filter(m => th.newer || +new Date(m.createdAt) < stop);
      if (!known.length) return true;
      const end = th.newer ? +new Date(known[known.length - 1].createdAt) : stop;
      let after = {at: cursorOf(known[0]).at, id: '00000000-0000-0000-0000-000000000000'};
      let from = +new Date(known[0].createdAt) - 1;
      for (let n = 0; n < 4 && from < end; n++) {
        const page = await relay('messages.list', {conversationId: id, after});
        if (moved()) return true;
        mergePeople(page.people);
        const last: Message | undefined = page.messages[page.messages.length - 1];
        mergePage(id, page.messages, from, page.newer && last ? +new Date(last.createdAt) : Infinity);
        bump();
        if (!page.newer || !last) {
          if (th.newer) showQueued(id); // reached the live end
          th.newer = false;
          return true;
        }
        after = cursorOf(last);
        from = +new Date(last.createdAt);
      }
    } catch {
      return false; // the next catch-up tries again
    }
    return true;
  }
  // Sending: the message shows at once and is saved in the outgoing queue before any
  // network attempt. Every attempt uses the same clientId; the server answers a repeat with
  // the original message, so a lost reply never makes a duplicate. Only a refusal from the
  // server marks it failed.
  //
  // Two lanes, so a slow upload never holds back a text:
  // - the message lane sends texts, polls, company stickers, and files whose upload is
  //   done, one at a time, as soon as they're ready;
  // - the upload lane uploads files, two at a time, then hands them to the message lane.
  // Order, as in WhatsApp: in a chat, messages without a file go in the order written, and
  // so do files among themselves; a text written after a photo can arrive before the photo
  // while it uploads (everyone, me included, then sees the photo after that text: it takes
  // the server's time once sent). A reply to a message still in the queue waits for it, and
  // the messages after the reply in that chat wait too, so they keep their order.
  function localOf(item: OutItem): Message {
    const f = item.file;
    // A forward waiting in the queue shows the message it copies, marked forwarded.
    if (item.forward)
      return {
        id: 'local-' + item.clientId,
        clientId: item.clientId,
        conversationId: item.conversationId,
        sender: me,
        kind: item.forward.kind,
        body: item.body,
        sticker: !!item.forward.sticker,
        poll: item.forward.poll ? {...item.forward.poll, votes: []} : null,
        forwarded: true,
        createdAt: item.createdAt,
        reply: null,
        file: item.forward.file || null,
        reactions: [],
        pending: item.state === 'queued',
        failed: item.state === 'failed',
        error: item.error,
      };
    return {
      id: 'local-' + item.clientId,
      clientId: item.clientId,
      conversationId: item.conversationId,
      sender: me,
      kind: item.companySticker
        ? 'image'
        : f
        ? f.voice
          ? 'voice'
          : /^image\//.test(f.mime)
          ? 'image'
          : 'file'
        : item.poll
        ? 'poll'
        : item.location
        ? 'location'
        : 'text',
      body: item.body,
      sticker: !!item.sticker,
      poll: item.poll
        ? {
            multiple: item.poll.multiple,
            options: item.poll.options.map((text, id) => ({id, text})),
            votes: [],
          }
        : null,
      location: item.location || null,
      mentions: item.mentions,
      mentionAll: item.mentionAll,
      createdAt: item.createdAt,
      reply: item.replyTo || null,
      file: f
        ? {name: f.name, size: f.size, mime: f.mime}
        : item.companySticker
        ? {name: 'Sticker', size: 0, mime: 'image/webp'}
        : null,
      reactions: [],
      pending: item.state === 'queued',
      failed: item.state === 'failed',
      error: item.error,
      upload: f
        ? {...f}
        : item.companySticker
        ? {uri: item.companySticker.url, name: 'Sticker', mime: 'image/webp', size: 0, voice: false}
        : undefined,
    };
  }
  // After the sign-out wipe nothing is written back: sends and uploads still running finish
  // in memory only (user ids are handed over to replacements).
  let wiped = false;
  const saveQueue = () => (wiped ? Promise.resolve(false) : saveOutbox(me, outbox));
  const saveDraftsNow = () => (wiped ? Promise.resolve(false) : saveDrafts(me, drafts));
  async function keep(clientId: string, file: NonNullable<OutItem['file']>) {
    const kept = await keepFile(clientId, file);
    if (wiped) dropFile({file: kept} as OutItem);
    return kept;
  }
  function enqueue(item: OutItem) {
    outbox.push(item);
    saveQueue();
    upsert(localOf(item));
    bump();
    kick(true);
  }
  // Called once when a queued item is finally sent (true) or refused (false): how a forward
  // learns which chats didn't get it. Only in memory.
  const settleHooks = new Map<string, (ok: boolean) => void>();
  function settle(clientId: string, ok: boolean) {
    const hook = settleHooks.get(clientId);
    settleHooks.delete(clientId);
    hook?.(ok);
  }
  // Files whose copy into the app's own folder (keepFile) is still running: they already hold
  // their place in the queue (the order picked), and upload once the copy is done.
  const preparing = new Set<string>();
  const UPLOADS_AT_ONCE = 2;
  const needsUpload = (item: OutItem) => !!item.file && !item.fileId;
  const waiting = (item: OutItem) => (retryAt.get(item.clientId) || 0) > Date.now();
  // Whether the message lane may send this item now (see the order rules above).
  function ready(item: OutItem, index: number) {
    if (item.state !== 'queued' || needsUpload(item) || waiting(item)) return false;
    const quoted = item.replyTo?.id.startsWith('local-')
      ? item.replyTo.id.slice('local-'.length)
      : null;
    if (quoted && outbox.some(i => i.clientId === quoted && i.state === 'queued'))
      return false;
    for (let i = 0; i < index; i++) {
      const before = outbox[i];
      if (
        before.state === 'queued' &&
        before.conversationId === item.conversationId &&
        !!before.file === !!item.file
      )
        return false;
    }
    return true;
  }
  // Runs both lanes. now: the connection is back (or the app reopened), so items waiting
  // after a network failure go at once.
  function kick(now = false) {
    if (closed) return;
    if (now) retryAt.clear();
    sendLane();
    uploadLane();
  }
  // Wakes the lanes when the next item that failed on the network may be tried again.
  function scheduleRetry() {
    if (outboxTimer) clearTimeout(outboxTimer);
    outboxTimer = null;
    if (closed) return;
    let next = Infinity;
    for (const item of outbox)
      if (item.state === 'queued' && waiting(item))
        next = Math.min(next, retryAt.get(item.clientId)!);
    if (next < Infinity)
      outboxTimer = setTimeout(() => {
        outboxTimer = null;
        kick();
      }, next - Date.now());
  }
  async function sendLane() {
    if (sendingNow || closed) return;
    sendingNow = true;
    try {
      for (;;) {
        const item = outbox.find(ready);
        if (!item || closed) return;
        try {
          sent(item, await deliver(item));
        } catch (error: any) {
          failed(item, error);
        }
      }
    } finally {
      sendingNow = false;
      scheduleRetry();
    }
  }
  function uploadLane() {
    for (const item of outbox) {
      if (closed || uploading.size >= UPLOADS_AT_ONCE) return;
      if (
        item.state !== 'queued' ||
        !needsUpload(item) ||
        uploading.has(item.clientId) ||
        preparing.has(item.clientId) ||
        waiting(item)
      )
        continue;
      uploading.add(item.clientId);
      upload(item)
        .then(
          () => sendLane(), // its turn to be sent
          error => failed(item, error),
        )
        .finally(() => {
          uploading.delete(item.clientId);
          uploadLane();
          scheduleRetry();
        });
    }
  }
  function sent(item: OutItem, message: Message) {
    outbox = outbox.filter(i => i.clientId !== item.clientId);
    retryAt.delete(item.clientId);
    // Replies written to this message while it was still sending now quote it by its real
    // id (they waited for it).
    for (const later of outbox)
      if (later.replyTo?.id === 'local-' + item.clientId)
        later.replyTo = {...later.replyTo, id: message.id};
    saveQueue();
    dropFile(item);
    progress.delete(item.clientId);
    onMessage(message);
    settle(item.clientId, true);
    // A sticker made from a photo: keep the panel's small WebP in the tray from now on.
    if (item.stickerId && message.sticker && message.file?.url)
      stickers.replaceWith(item.stickerId, message.file.url).catch(() => {});
  }
  function failed(item: OutItem, error: any) {
    progress.delete(item.clientId);
    if (!outbox.includes(item)) return; // cancelled meanwhile
    // A panel fault that never clears for this message counts as a refusal in the end.
    if (transient(error) && !(relayedServerError(error) && item.attempts >= RELAYED_SENDS)) {
      // Wait, then try again; reconnecting or reopening the app retries sooner.
      item.attempts += 1;
      retryAt.set(item.clientId, Date.now() + backoff(item.attempts));
      saveQueue();
      bump();
      return;
    }
    // A refused upload can't continue: free its space on the server.
    if (item.uploadId && !item.fileId) {
      cancelRemoteUpload(item.conversationId, item.uploadId);
      item.uploadId = undefined;
    }
    item.state = 'failed';
    item.error = error?.message;
    saveQueue();
    upsert(localOf(item));
    bump();
    settle(item.clientId, false);
  }
  async function upload(item: OutItem) {
    progress.set(item.clientId, 0);
    bump();
    let last = 0;
    const uploaded = await uploadFile(
      item.conversationId,
      item.file!,
      fraction => {
        progress.set(item.clientId, fraction);
        if (fraction - last >= 0.05 || fraction === 1) {
          last = fraction;
          render();
        }
      },
      cancel => cancels.set(item.clientId, cancel),
      {
        uploadId: item.uploadId,
        // Kept with the queue, so even an app restart continues this upload.
        onSession: id => {
          item.uploadId = id;
          saveQueue();
        },
      },
    ).finally(() => cancels.delete(item.clientId));
    item.fileId = uploaded.id; // a later retry only sends the message
    item.uploadId = undefined;
    saveQueue();
  }
  // Sends one item whose file (if any) is uploaded.
  async function deliver(item: OutItem): Promise<Message> {
    // A forward: the panel copies the message. Same clientId on every try, so never twice.
    if (item.forward) {
      const {message} = await relay('messages.send', {
        conversationId: item.conversationId,
        clientId: item.clientId,
        forwardOf: item.forward.id,
      });
      return message;
    }
    // A /command (/help, /status ...) is answered by the panel in the phone's language, not the text's.
    const command = isCommandText(item.body);
    // A question for the CEO agent: through durar_ai_relay, same queue, same client id.
    if (!item.poll && !item.location && routeToAgent(item, state.agent?.conversationId ?? null))
      return askAgent(item.clientId, item.body, command ? language() : languageOf(item.body));
    const {message} = await relay('messages.send', {
      conversationId: item.conversationId,
      clientId: item.clientId,
      body: item.body,
      ...(command && convs.get(item.conversationId)?.peer === ASSISTANT ? {lang: language()} : {}),
      ...(item.mentions?.length ? {mentions: item.mentions} : {}),
      ...(item.mentionAll ? {mentionAll: true} : {}),
      // A quoted message that never reached the server can't be quoted there.
      ...(item.replyTo && !item.replyTo.id.startsWith('local-')
        ? {replyTo: item.replyTo.id}
        : {}),
      ...(item.fileId ? {fileId: item.fileId, voice: !!item.file?.voice} : {}),
      ...(item.poll ? {poll: item.poll} : {}),
      ...(item.location ? {location: item.location} : {}),
      ...(item.sticker ? {sticker: true} : {}),
      ...(item.companySticker ? {companySticker: item.companySticker.id} : {}),
    });
    return message;
  }
  // A poll: shows at once and goes through the queue like a message.
  // A sticker: its picture goes through the queue like a photo, and the panel makes the
  // WebP everyone sees. Sent stickers go to the top of Recent.
  async function sendSticker(conversationId: string, sticker: Sticker, replyTo?: Message | null) {
    // A company sticker goes by its id: nothing to upload.
    if (sticker.source === 'company') {
      stickers.used(sticker.id);
      return enqueue({
        clientId: uid(),
        conversationId,
        createdAt: new Date().toISOString(),
        body: '',
        sticker: true,
        companySticker: {id: sticker.id.slice('company:'.length), url: sticker.uri || ''},
        replyTo: replyTo ? quoteOf(replyTo) : null,
        state: 'queued',
        attempts: 0,
      });
    }
    const file = await stickers.fileFor(sticker);
    stickers.used(sticker.id);
    const clientId = uid();
    enqueue({
      clientId,
      conversationId,
      createdAt: new Date().toISOString(),
      body: '',
      file: await keep(clientId, {...file, voice: false}),
      sticker: true,
      stickerId: sticker.source === 'mine' ? sticker.id : undefined,
      replyTo: replyTo ? quoteOf(replyTo) : null,
      state: 'queued',
      attempts: 0,
    });
  }
  function sendPoll(
    conversationId: string,
    input: {question: string; options: string[]; multiple: boolean},
  ) {
    const question = input.question.trim();
    const options = input.options.map(o => o.trim()).filter(Boolean);
    enqueue({
      clientId: uid(),
      conversationId,
      createdAt: new Date().toISOString(),
      body: question,
      poll: {question, options, multiple: input.multiple},
      state: 'queued',
      attempts: 0,
    });
  }
  // My current location (location.ts): shows at once and goes through the queue like a message.
  function sendLocation(conversationId: string, location: MessageLocation, replyTo?: Message | null) {
    enqueue({
      clientId: uid(),
      conversationId,
      createdAt: new Date().toISOString(),
      body: location.address || coordsText(location),
      location,
      replyTo: replyTo ? quoteOf(replyTo) : null,
      state: 'queued',
      attempts: 0,
    });
  }
  // My answer to a poll: the options I chose now ([] takes my vote back). Shown at once;
  // the panel's answer (and its push to every member) has everyone's counts.
  async function vote(m: Message, options: number[]) {
    if (!m.poll) return;
    upsert({
      ...m,
      poll: {
        ...m.poll,
        votes: [
          ...m.poll.votes.filter(v => v.user !== me),
          ...options.map(option => ({user: me, option})),
        ],
      },
    });
    bump();
    try {
      const {message} = await relay('messages.vote', {messageId: m.id, options});
      if (message) upsert(message);
      bump();
    } catch (error) {
      loadMessages(m.conversationId);
      throw error;
    }
  }
  // What a reply shows of the message it answers, until the server's copy arrives.
  const quoteOf = (m: Message) => ({
    id: m.id,
    sender: m.sender,
    body: m.body,
    file: m.sticker ? 'Sticker' : m.file?.name,
  });
  async function send(
    conversationId: string,
    body: string,
    replyTo?: Message | null,
    mention?: {users: string[]; all: boolean},
  ) {
    if (body.length > state.limits.body)
      throw withStatus(t('message.too.long', {max: state.limits.body}), 400);
    enqueue({
      clientId: uid(),
      conversationId,
      createdAt: new Date().toISOString(),
      body,
      mentions: mention?.users,
      mentionAll: mention?.all,
      replyTo: replyTo ? quoteOf(replyTo) : null,
      state: 'queued',
      attempts: 0,
    });
  }
  // The chat is fixed when the file is chosen. The file takes its place in the queue at once
  // (before the copy to the app's folder, which takes longer for big files), so files sent
  // together are posted in the order picked even when a later copy or upload finishes first.
  async function sendFile(
    conversationId: string,
    file: {
      uri: string;
      name: string;
      mime: string;
      size: number;
      original?: boolean;
      compressed?: boolean;
    },
    voice = false,
    replyTo?: Message | null,
    caption = '',
  ) {
    if (file.size > state.limits.fileBytes)
      throw new Error(
        `${file.name} is larger than ${Math.floor(
          state.limits.fileBytes / 1048576,
        )} MB.`,
      );
    const clientId = uid();
    const item: OutItem = {
      clientId,
      conversationId,
      createdAt: new Date().toISOString(),
      body: caption,
      file: {...file, voice},
      replyTo: replyTo ? quoteOf(replyTo) : null,
      state: 'queued',
      attempts: 0,
    };
    preparing.add(clientId);
    enqueue(item);
    try {
      const kept = await keep(clientId, item.file!);
      if (outbox.includes(item)) {
        item.file = kept;
        saveQueue();
      } else dropFile({...item, file: kept}); // cancelled while copying
    } finally {
      preparing.delete(clientId);
      kick();
    }
  }
  function retryMessage(m: Message) {
    const item = outbox.find(i => i.clientId === m.clientId);
    if (!item) return Promise.resolve();
    item.state = 'queued';
    item.error = undefined;
    item.attempts = 0;
    saveQueue();
    upsert(localOf(item));
    bump();
    kick(true);
    return Promise.resolve();
  }
  // Cancel a message not sent yet (stops its upload).
  function discard(m: Message) {
    const item = outbox.find(i => i.clientId === m.clientId);
    if (item) {
      outbox = outbox.filter(i => i !== item);
      cancels.get(item.clientId)?.();
      if (item.uploadId && !item.fileId)
        cancelRemoteUpload(item.conversationId, item.uploadId);
      saveQueue();
      dropFile(item);
      retryAt.delete(item.clientId);
      settle(item.clientId, true); // cancelled on purpose: not a failure to report
    }
    const th = thread(m.conversationId);
    th.list = th.list.filter(x => x.clientId !== m.clientId || x.sender !== me);
    progress.delete(m.clientId || '');
    bump();
  }
  const pendingCount = () => outbox.filter(i => i.state === 'queued').length;
  const draftOf = (id: string) => drafts.get(id) || '';
  function setDraft(id: string, text: string) {
    if ((drafts.get(id) || '') === text) return;
    if (text.trim()) drafts.set(id, text);
    else drafts.delete(id);
    if (draftTimer) clearTimeout(draftTimer);
    draftTimer = setTimeout(() => saveDraftsNow(), 600);
    render();
  }
  async function edit(m: Message, body: string, mentions?: string[]) {
    upsert({
      ...m,
      body,
      ...(mentions ? {mentions} : {}),
      editedAt: new Date().toISOString(),
    });
    bump();
    try {
      await relay('messages.edit', {
        messageId: m.id,
        body,
        ...(mentions ? {mentions} : {}),
      });
    } catch (error) {
      loadMessages(m.conversationId);
      throw error;
    }
  }
  async function remove(m: Message, everyone: boolean) {
    await relay('messages.delete', {messageId: m.id, everyone});
    const th = thread(m.conversationId);
    if (everyone)
      upsert({...m, deleted: true, body: '', file: null, reactions: []});
    else {
      hidden.add(m.id);
      th.list = th.list.filter(x => x.id !== m.id);
      // Out of the phone's saved copy too (scrolling back, search read it).
      chatCache.unsave(m.conversationId, m);
    }
    refreshPinned({...m, deleted: true}); // gone from the pinned list too
    bump();
  }
  async function react(m: Message, emoji: string) {
    const current = m.reactions.find(r => r.user === me)?.emoji;
    const next = current === emoji ? null : emoji;
    upsert({
      ...m,
      reactions: [
        ...m.reactions.filter(r => r.user !== me),
        ...(next ? [{user: me, emoji: next}] : []),
      ],
    });
    bump();
    try {
      await relay('messages.react', {messageId: m.id, emoji: next});
    } catch (error) {
      loadMessages(m.conversationId);
      throw error;
    }
  }
  async function translate(m: Message, lang: 'ar' | 'en' | null) {
    const {translation} = await relay('messages.translate', {
      messageId: m.id,
      lang,
    });
    const current = thread(m.conversationId).list.find(x => x.id === m.id);
    if (current) upsert({...current, translation});
    bump();
  }
  // ---------- pinned messages and group members ----------
  const pins = new Map<string, Message[]>();
  const members = new Map<string, string[]>();
  // Answers can arrive out of order after quick pin changes; only the newest counts.
  const pinTickets = new Map<string, number>();
  const nextPinTicket = (id: string) => {
    const n = (pinTickets.get(id) || 0) + 1;
    pinTickets.set(id, n);
    return n;
  };
  async function loadPins(id: string) {
    const ticket = nextPinTicket(id);
    try {
      const result = await relay<{pins: Message[]}>('messages.pins', {
        conversationId: id,
      });
      if (pinTickets.get(id) !== ticket) return;
      pins.set(id, result.pins);
      bump();
    } catch {
      /* the last list stays */
    }
  }
  async function pin(m: Message, pinned: boolean) {
    const ticket = nextPinTicket(m.conversationId);
    const result = await relay<{pins: Message[]}>('messages.pin', {
      messageId: m.id,
      pinned,
    });
    if (pinTickets.get(m.conversationId) !== ticket) return;
    pins.set(m.conversationId, result.pins);
    bump();
  }
  // A pinned message that was edited, deleted or hidden updates in the list.
  function refreshPinned(m: Message) {
    const list = pins.get(m.conversationId);
    if (!list?.some(p => p.id === m.id)) return;
    pins.set(
      m.conversationId,
      m.deleted
        ? list.filter(p => p.id !== m.id)
        : list.map(p => (p.id === m.id ? {...p, ...m} : p)),
    );
  }
  // ---------- file links ----------
  // The panel's file links expire (links.ts). The open chat asks for fresh ones before they do:
  // when it opens, when the app comes back to the screen, and every 10 minutes while it stays
  // open. A photo or file that fails to load asks for its own (freshFile). New links are merged
  // into the messages by id, so the list, its order, its scroll and pending messages stay.
  const linkRefresh = new Map<string, Promise<void>>(); // chat -> a refresh under way
  const forcedAt = new Map<string, number>(); // message -> when its link was last forced
  let linkOperation = true; // false: the ERP relay is older than files.link
  type PreviewImages = Record<string, {url: string; expiresAt: string}>;
  function applyFiles(
    conversationId: string,
    files: Record<string, FileInfo>,
    links: PreviewImages = {},
  ) {
    // A new list with the changed messages, or null when none changed. The thread's list is
    // replaced, never changed in place (see Thread), so the chat redraws those bubbles.
    const merge = (list: Message[]) => {
      let copy: Message[] | null = null;
      for (let i = 0; i < list.length; i++) {
        const file = files[list[i].id];
        const image = links[list[i].id];
        const newFile = !!file && !!list[i].file;
        const newImage = !!image?.url && !!list[i].link;
        if (!newFile && !newImage) continue;
        copy ||= list.slice();
        copy[i] = {
          ...list[i],
          ...(newFile ? {file: {...list[i].file!, ...file}} : null),
          ...(newImage ? {link: {...list[i].link!, image: {url: image.url, expiresAt: image.expiresAt}}} : null),
        };
      }
      return copy;
    };
    const th = threads.get(conversationId);
    const list = th && merge(th.list);
    if (th && list) th.list = list;
    const pinned = pins.get(conversationId);
    const pinnedList = pinned && merge(pinned);
    if (pinnedList) pins.set(conversationId, pinnedList);
    if (list || pinnedList) bump();
  }
  // Fresh links for these messages, put into the chat. An older ERP relay without files.link:
  // the chat's latest page brings fresh links for the messages it has.
  async function loadLinks(conversationId: string, ids: string[]) {
    const files: Record<string, FileInfo> = {};
    const links: PreviewImages = {};
    try {
      if (!linkOperation) throw withStatus('This messenger operation is not available', 403);
      for (let i = 0; i < ids.length; i += 200) {
        const result = await relay<{files: Record<string, FileInfo>; links?: PreviewImages}>('files.link', {
          conversationId,
          messageIds: ids.slice(i, i + 200),
        });
        Object.assign(files, result.files);
        if (result.links) Object.assign(links, result.links); // an older panel has none
      }
    } catch (error: any) {
      if (!/operation is not available/i.test(error?.message || '')) throw error;
      linkOperation = false;
      const {messages} = await relay<{messages: Message[]}>('messages.list', {conversationId});
      for (const m of messages) {
        if (!ids.includes(m.id)) continue;
        if (m.file) files[m.id] = m.file;
        if (m.link?.image) links[m.id] = m.link.image;
      }
    }
    applyFiles(conversationId, files, links);
    return files;
  }
  const hasLink = (m: Message) =>
    !!m.file?.url && !m.pending && !m.failed && !m.id.startsWith('local-');
  function refreshLinks(conversationId: string) {
    const running = linkRefresh.get(conversationId);
    if (running) return running;
    const now = Date.now();
    const ids = [
      ...new Set(
        [...thread(conversationId).list, ...(pins.get(conversationId) || [])]
          .filter(
            m =>
              (hasLink(m) && linkExpiring(m.file, now)) ||
              (!m.pending && !m.failed && !m.deleted && !m.id.startsWith('local-') && previewImageExpiring(m, now)),
          )
          .map(m => m.id),
      ),
    ];
    if (!ids.length) return Promise.resolve();
    const job = loadLinks(conversationId, ids)
      .then(() => undefined)
      .catch(() => {
        /* offline: the next open, return to the app or timer tries again */
      })
      .finally(() => linkRefresh.delete(conversationId));
    linkRefresh.set(conversationId, job);
    return job;
  }
  const linkTimer = setInterval(() => {
    if (state.foreground && state.active) refreshLinks(state.active);
  }, 10 * 60_000);
  const latestOf = (m: Message) =>
    threads.get(m.conversationId)?.list.find(x => x.id === m.id) ||
    pins.get(m.conversationId)?.find(x => x.id === m.id) ||
    m;
  // This message's file with a link that works now: the copy on hand while its link has time
  // left, otherwise a fresh one from the panel. force: the link just failed to load, so ask
  // even if it looks valid (at most once in 30 seconds per message). Never throws for a lost
  // connection: the file on hand comes back and the caller's retry tries again.
  async function freshFile(m: Message, options: {force?: boolean} = {}): Promise<FileInfo> {
    const current = latestOf(m);
    const file = current.file || m.file;
    if (!file) throw new Error(t('message.no.file'));
    if (!hasLink(current)) return file;
    const now = Date.now();
    const recently = now - (forcedAt.get(m.id) || 0) < 30_000;
    if (recently || (!options.force && !linkExpiring(file, now, 5 * 60_000))) return file;
    if (options.force) forcedAt.set(m.id, now);
    try {
      const files = await loadLinks(m.conversationId, [m.id]);
      return files[m.id] ? {...file, ...files[m.id]} : latestOf(m).file || file;
    } catch {
      return file;
    }
  }
  async function membersOf(id: string) {
    const known = members.get(id);
    if (known) return known;
    const result = await relay<{
      members: {user: string}[];
      people: Record<string, Person>;
    }>('conversations.members', {conversationId: id});
    mergePeople(result.people);
    const list = result.members.map(x => x.user);
    members.set(id, list);
    return list;
  }
  async function openDirect(user: string) {
    const existing = [...convs.values()].find(
      c => c.kind === 'direct' && c.peer === user,
    );
    if (existing) return existing.id;
    const {conversation} = await relay('conversations.direct', {user});
    mergeConv(conversation);
    bump();
    return conversation.id as string;
  }
  // Forwarding goes through the outgoing queue, as a message does: each copy shows at once as
  // pending in its chat, waits for the connection and is retried with the same clientId. In
  // each chat the messages go in the order given, then the comment (if any) as a plain text.
  // failed: the names of the chats where something was refused in the end (or a new direct
  // chat could not be opened); it settles once every copy is sent or refused.
  async function forward(
    messages: Message[],
    targets: {conversationId?: string; user?: string}[],
    comment = '',
  ): Promise<{chats: number; failed: Promise<string[]>}> {
    const note = comment.trim() ? comment.replace(/\s+$/, '') : '';
    if (note.length > state.limits.body)
      throw withStatus(t('message.too.long', {max: state.limits.body}), 400);
    const unreachable: string[] = [];
    const chats: string[] = [];
    for (const target of targets) {
      if (target.conversationId) chats.push(target.conversationId);
      else
        try {
          // An existing direct chat needs no network; a new one must be opened on the server.
          chats.push(await openDirect(target.user!));
        } catch {
          unreachable.push(personOf(people, target.user!).name);
        }
    }
    const results: Promise<string | null>[] = [];
    const base = Date.now();
    let n = 0;
    for (const conversationId of chats) {
      const outcomes: Promise<boolean>[] = [];
      const queue = (item: Omit<OutItem, 'clientId' | 'conversationId' | 'createdAt' | 'state' | 'attempts'>) => {
        const clientId = uid();
        outcomes.push(new Promise<boolean>(resolve => settleHooks.set(clientId, resolve)));
        enqueue({
          ...item,
          clientId,
          conversationId,
          // A millisecond apart, so they show in this order while they wait.
          createdAt: new Date(base + n++).toISOString(),
          state: 'queued',
          attempts: 0,
        });
      };
      for (const m of messages)
        queue({
          body: m.body,
          forward: {
            id: m.id,
            kind: m.kind,
            file: m.file || null,
            sticker: m.sticker,
            poll: m.poll || null,
          },
        });
      if (note) queue({body: note});
      results.push(
        Promise.all(outcomes).then(ok => {
          if (ok.every(Boolean)) return null;
          const c = convs.get(conversationId);
          return c ? convTitle(c, people) : 'a chat';
        }),
      );
    }
    return {
      chats: chats.length,
      failed: Promise.all(results).then(names => [
        ...unreachable,
        ...(names.filter(Boolean) as string[]),
      ]),
    };
  }
  async function createGroup(title: string, users: string[]) {
    const {conversation} = await relay('groups.create', {title, users});
    mergeConv(conversation);
    bump();
    return conversation.id as string;
  }
  async function groupAction(operation: string, data: Record<string, unknown>) {
    const result = await relay(operation, data);
    if (result?.conversation) mergeConv(result.conversation);
    bump();
    return result;
  }
  async function settings(id: string, change: Record<string, unknown>) {
    const {conversation} = await relay('conversations.settings', {
      conversationId: id,
      ...change,
    });
    mergeConv(conversation, !change.clear);
    if (change.clear) {
      threads.delete(id);
      await chatCache.drop(id); // its saved history goes too
      await loadMessages(id);
    }
    bump();
  }
  // ---------- the General requests bot ----------
  // The panel posts this person's newest General Requests into their chat with the bot.
  async function requestHistory() {
    await relay('requests.history', {});
  }

  // ---------- group action buttons ----------
  // A private tap (nothing is posted in the chat): the button I pressed last fills with its time.
  async function tapAction(id: string, button: string) {
    const {tap} = await relay<{tap: {id: string; button: string; label: string; at: string}}>('actions.tap', {
      conversationId: id,
      button,
    });
    const c = convs.get(id);
    if (c) convs.set(id, {...c, lastTap: {id: tap.id, button: tap.button, at: tap.at}});
    bump();
    return tap;
  }
  async function undoTap(id: string, tapId: string, before: Conversation['lastTap']) {
    await relay('actions.undo', {tapId});
    const c = convs.get(id);
    if (c && c.lastTap?.id === tapId) convs.set(id, {...c, lastTap: before || null});
    bump();
  }
  // ---------- blocking ----------
  const isBlocked = (user?: string | null) => !!user && blocked.has(user);
  // The messages saved on this phone that match (newest first), read from disk: in one chat,
  // or in all of them. Includes chats and history not loaded in memory.
  // `cancelled` stops a stale search at its next chunk.
  const searchSaved = (query: string, conversationId?: string, cancelled?: () => boolean) =>
    searchCached(chatCache.allMessages(conversationId, cancelled), query, 50, cancelled)
      .then(found => found.filter(m => !hidden.has(m.id)))
      .catch(() => [] as Message[]);
  // Direct chats with blocked people: CallKit ends their calls without ringing.
  const blockedChats = () =>
    [...convs.values()]
      .filter(c => c.kind === 'direct' && isBlocked(c.peer))
      .map(c => c.id);
  const directWith = (user: string) =>
    [...convs.values()].find(c => c.kind === 'direct' && c.peer === user);
  async function block(user: string) {
    if (user === me || blocked.has(user)) return;
    blocked.add(user);
    await saveBlocked(me, blocked);
    const direct = directWith(user);
    syncBlockedCalls(blockedChats());
    // Muted on the server, so their messages stop reaching this phone as notifications.
    if (direct)
      settings(direct.id, {
        mutedUntil: new Date(
          Date.now() + 100 * 365 * 24 * 3_600_000,
        ).toISOString(),
      }).catch(() => {});
    // HR sees every block next to the reports.
    sendReport({type: 'Block', reportedUser: user, conversationId: direct?.id}).catch(
      () => {},
    );
    bump();
  }
  async function unblock(user: string) {
    if (!blocked.delete(user)) return;
    await saveBlocked(me, blocked);
    syncBlockedCalls(blockedChats());
    const direct = directWith(user);
    if (direct) settings(direct.id, {mutedUntil: null}).catch(() => {});
    bump();
  }

  // At most one "typing" signal every 3 seconds, per chat: typing in another chat right
  // after still shows there.
  const lastTyping = new Map<string, number>();
  function sendTyping(id: string) {
    if (Date.now() - (lastTyping.get(id) || 0) < 3000) return;
    lastTyping.set(id, Date.now());
    relay('typing', {conversationId: id}).catch(() => {});
  }
  async function refreshPresence(users: string[]) {
    try {
      const {lastSeen} = await relay('presence', {users});
      for (const [user, at] of Object.entries(lastSeen))
        if (people.has(user)) people.get(user)!.lastSeenAt = at as string;
      render(); // last seen isn't saved by itself
    } catch {
      /* best effort */
    }
  }
  // ---------- the chat list ----------
  // The directory from the last start and the saved pictures' index (avatarCache.ts), so
  // names and photos show at once instead of logins and initials. The server's directory
  // replaces it as soon as it answers (loadDirectory).
  async function restoreLists() {
    const [saved] = await Promise.all([loadDirectoryCache(me), loadAvatars()]);
    if (closed) return;
    for (const p of saved.people) if (!people.has(p.user)) people.set(p.user, p);
    // An empty saved copy counts as old: the server is asked.
    if (saved.people.length && saved.at <= Date.now()) directoryAt = saved.at;
  }
  // The green dots in the chat list: everyone with a direct chat, in one call per 500 (the
  // panel's limit). The list asks every minute while it shows; a quick look back from a
  // chat doesn't ask again within 20 seconds.
  let listPresenceAt = 0;
  async function refreshListPresence() {
    if (Date.now() - listPresenceAt < 20_000) return;
    listPresenceAt = Date.now();
    const users = [
      ...new Set(
        [...convs.values()]
          .filter(c => c.kind === 'direct' && c.peer && c.peer !== me && c.peer !== ASSISTANT)
          .map(c => c.peer!),
      ),
    ];
    for (let i = 0; i < users.length; i += 500)
      await refreshPresence(users.slice(i, i + 500));
  }
  // Signing out on purpose wipes the employee's chats, drafts and queue from the
  // phone; an automatic sign-out (30 days, password changed) keeps them for next time.
  // A save waiting or running would write after the wipe (and user ids are handed over to
  // replacements): nothing more is saved (the queue, drafts and copied files included), the
  // chat cache's running save finishes, then the wipe.
  const offSignOut = onBeforeSignOut(async wipeAll => {
    if (!wipeAll) return;
    wiped = true;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    if (draftTimer) clearTimeout(draftTimer);
    draftTimer = null;
    await chatCache.close();
    await wipe(me);
    await clearFlags();
  });
  function stop() {
    closed = true;
    setPendingSource(null);
    netinfo();
    clearInterval(reconcile);
    clearInterval(linkTimer);
    offSignOut();
    if (bootTimer) clearTimeout(bootTimer);
    if (flushTimer) clearTimeout(flushTimer);
    if (outboxTimer) clearTimeout(outboxTimer);
    if (saveTimer) clearTimeout(saveTimer);
    if (draftTimer) {
      clearTimeout(draftTimer);
      saveDraftsNow();
    }
    endStream('stop');
    if (grace) clearTimeout(grace);
    stopPolling();
    if (retry) clearTimeout(retry);
    appState.remove();
    for (const map of typing.values())
      for (const timer of map.values()) clearTimeout(timer);
  }

  return {
    people,
    convs,
    threads,
    pins,
    loadPins,
    pin,
    membersOf,
    typing,
    liveCalls,
    state,
    thread,
    start,
    stop,
    resync: () => resync(),
    // The panel's number of the last change applied here (0: none yet, or an older panel).
    lastSeq: () => lastSeq,
    noteSeq,
    seed,
    loadDirectory,
    loadMessages,
    loadUnread,
    loadDay,
    // Whether the open chat could need a fresh look at names (see people above).
    peopleVersion: () => peopleVersion,
    blockedCount: () => blocked.size,
    // The chat the phone doesn't have yet: "ok", "gone" (not there or not mine) or "offline".
    fetchConversation: refreshConv,
    send,
    sendFile,
    sendPoll,
    sendLocation,
    sendSticker,
    // Making a sticker: the picture with its background removed by the panel.
    removeBackground: (conversationId: string, file: {uri: string; mime: string}) =>
      removeBackground(conversationId, file),
    stickers,
    vote,
    retryMessage,
    discard,
    pendingCount,
    progress,
    draftOf,
    setDraft,
    edit,
    remove,
    react,
    translate,
    forward,
    openDirect,
    createGroup,
    groupAction,
    settings,
    tapAction,
    requestHistory,
    undoTap,
    markRead,
    markChatRead,
    sendTyping,
    refreshPresence,
    refreshListPresence,
    isBlocked,
    searchSaved,
    // What the chats saved on this phone take (Settings › Storage), without reading them.
    savedUsage: () => chatCache.usage(),
    block,
    unblock,
    setActive(id: string | null) {
      state.active = id;
      // Each chat opens at its newest messages: another chat's scroll doesn't carry over.
      state.nearBottom = true;
      if (id) {
        markRead(id);
        loadPins(id);
        refreshLinks(id);
      }
    },
    // Closing a chat. Only while it is still the open one: a chat opened on top of it (and
    // closed again) must not leave the chat underneath without its auto-read.
    leave(id: string) {
      if (state.active === id) state.active = null;
    },
    setNearBottom(value: boolean) {
      state.nearBottom = value;
    },
    onCalls(fn: CallListener) {
      callListeners.add(fn);
      return () => {
        callListeners.delete(fn);
      };
    },
    onCall,
    // A message arriving from the live stream (also how tests deliver one).
    receive: onMessage,
    // A message's file with a working link (photos, videos, voice notes, PDFs, downloads).
    freshFile,
    refreshLinks,
    me,
  };
}
export type Messenger = ReturnType<typeof createMessenger>;

const Context = createContext<{
  messenger: Messenger | null;
  version: number;
} | null>(null);

// The Messenger itself, without re-rendering on every change as useMessenger does: for a
// part that only acts on it, such as a photo asking for a fresh link. Null while signed out.
const Actions = createContext<Messenger | null>(null);
export function useMessengerActions() {
  return useContext(Actions);
}
// One Messenger per signed-in employee; none while Messenger is signed out.
export function MessengerProvider({
  user,
  children,
}: {
  user: string | null;
  children: React.ReactNode;
}) {
  const [version, setVersion] = useState(0);
  const pending = useRef(false);
  // Many events can arrive at once; re-render once per frame.
  const bump = useCallback(() => {
    if (pending.current) return;
    pending.current = true;
    requestAnimationFrame(() => {
      pending.current = false;
      setVersion(v => v + 1);
    });
  }, []);
  const messenger = useMemo(
    () => (user ? createMessenger(user, bump) : null),
    [user, bump],
  );
  useEffect(() => {
    if (!messenger) return;
    messenger.start();
    return () => messenger.stop();
  }, [messenger]);
  const value = useMemo(() => ({messenger, version}), [messenger, version]);
  return (
    <Actions.Provider value={messenger}>
      <Context.Provider value={value}>{children}</Context.Provider>
    </Actions.Provider>
  );
}
// For screens shown only while signed in.
export function useMessenger() {
  const value = useContext(Context);
  if (!value?.messenger)
    throw new Error('useMessenger needs a signed-in Messenger');
  return value as {messenger: Messenger; version: number};
}
export function useMaybeMessenger() {
  return useContext(Context)?.messenger || null;
}
export function totalUnread(m: Messenger) {
  let n = 0;
  for (const c of m.convs.values())
    if (
      !(c.mutedUntil && new Date(c.mutedUntil) > new Date()) &&
      !c.archived &&
      !(c.kind === 'direct' && m.isBlocked(c.peer))
    )
      n += c.unread || (c.markedUnread ? 1 : 0);
  return n;
}
// The Chat tab's badge; 0 while Messenger is signed out.
export function useUnread() {
  const value = useContext(Context);
  return value?.messenger ? totalUnread(value.messenger) : 0;
}
