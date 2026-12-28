// Searching inside a chat, as in WhatsApp: the header becomes a search bar (ChatSearchBar),
// the chat goes to the newest match with the words marked, and ▲ / ▼ step to older and newer
// matches. The messages on this phone are searched at once (also offline); the panel's
// search of the whole history (messages.find) is added when it answers. The calendar in the bar
// goes to a date instead: the first message of that day, or of the next day that has any.
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {BackHandler} from 'react-native';
import {relay} from './api';
import type {Messenger} from './store';
import type {Message} from './types';
import {formatDate, t} from './i18n';
import {
  keepPlace,
  localHits,
  mergeHits,
  MIN_QUERY,
  newer,
  normalize,
  older,
  type Hit,
} from './search';

// One of the panel's results (lib/messenger/store.ts findInConversation).
export type ServerHit = Hit & {
  sender: string;
  body: string;
  kind?: string;
  file?: string | null;
  match?: 'text' | 'file';
};
// How long typing pauses before the chat's saved messages are read.
const SCAN_WAIT = 250;
// The chat's rows show the loaded day before the chat goes to it.
const SHOW_WAIT = 60;
const fullDate = (d: Date) => formatDate(d, {day: 'numeric', month: 'short', year: 'numeric'});
const NO_HITS: Hit[] = [];
const NO_IDS: ReadonlySet<string> = new Set();

export function useChatSearch({
  messenger,
  id,
  list,
  loading,
  jumpTo,
}: {
  messenger: Messenger;
  id: string;
  // The chat's messages on this phone (the thread's list), and whether a page is loading.
  list: Message[];
  loading: boolean;
  // Scrolls to a message, loading the history around it when it isn't loaded (ChatScreen).
  jumpTo: (messageId: string, at?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  // What was typed, a moment after typing stops (ChatSearchBar waits).
  const [typed, setQuery] = useState('');
  const [server, setServer] = useState<{query: string; hits: ServerHit[]} | null>(null);
  // The search the panel couldn't answer (offline, an error): only this phone's matches show.
  const [failed, setFailed] = useState<string | null>(null);
  // The match shown, by message id. Until ▲ or ▼ is used it is the newest.
  const [current, setCurrent] = useState<string | null>(null);
  const moved = useRef(false);
  const place = useRef(0);
  const jumped = useRef<string | null>(null);

  const query = open && normalize(typed).length >= MIN_QUERY ? typed : '';
  const online = messenger.state.connection === 'online';
  const me = messenger.me;
  const blockedCount = messenger.blockedCount();
  const blocked = useCallback(
    (sender: string) => sender !== me && messenger.isBlocked(sender),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [messenger, me, blockedCount],
  );

  const local = useMemo(
    () => (query ? localHits(list, query, m => blocked(m.sender)) : (NO_HITS as Message[])),
    [list, query, blocked],
  );
  // This chat's messages saved on the phone (read from disk, so also history not loaded).
  const [saved, setSaved] = useState<{query: string; id: string; list: Message[]} | null>(null);
  useEffect(() => {
    if (!query) return;
    let live = true;
    // Waits for typing to pause; a stale scan stops at its next chunk.
    const timer = setTimeout(
      () =>
        messenger
          .searchSaved(query, id, () => !live)
          .then(list => live && setSaved({query, id, list})),
      SCAN_WAIT,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, id]);
  const answered = !!query && server?.query === query;
  useEffect(() => {
    if (!query || !online || answered) return;
    let live = true;
    relay<{results: ServerHit[]}>('messages.find', {conversationId: id, query})
      .then(({results}) => live && setServer({query, hits: results || []}))
      .catch(() => live && setFailed(query));
    return () => {
      live = false;
    };
  }, [query, online, answered, id]);

  const hits = useMemo(() => {
    if (!query) return NO_HITS;
    // The phone's copy decides for a message it has (edited, deleted, from someone blocked).
    const onPhone = new Set(list.map(m => m.id));
    const fromServer = answered
      ? server!.hits.filter(h => !onPhone.has(h.id) && !blocked(h.sender))
      : [];
    // Saved on the phone but not loaded: the panel's version wins when it has it too.
    const fromDisk =
      saved && saved.query === query && saved.id === id
        ? saved.list.filter(m => !onPhone.has(m.id) && !blocked(m.sender))
        : [];
    if (!fromServer.length && !fromDisk.length) return local;
    return mergeHits<Hit>(local, mergeHits<Hit>(fromServer, fromDisk));
  }, [query, answered, local, server, saved, id, list, blocked]);
  const ids = useMemo(() => hits.map(h => h.id), [hits]);
  const hitsRef = useRef(hits);
  hitsRef.current = hits;
  const index = current ? ids.indexOf(current) : -1;

  // A new search starts at the newest match again.
  useEffect(() => {
    moved.current = false;
    place.current = 0;
    jumped.current = null;
    setCurrent(null);
  }, [query]);
  useEffect(() => {
    if (!ids.length) return void (current && setCurrent(null));
    const at = moved.current ? keepPlace(ids, current, place.current) : 0;
    if (ids[at] !== current) setCurrent(ids[at]);
  }, [ids, current]);
  // The chat goes to the match shown, once each time it changes (after a page loading).
  const jump = useRef(jumpTo);
  jump.current = jumpTo;
  useEffect(() => {
    if (!current || loading || jumped.current === current) return;
    jumped.current = current;
    jump.current(current, hitsRef.current.find(h => h.id === current)?.createdAt);
  }, [current, loading]);

  // Going to a date. The note under the bar says when that day has no messages.
  const [dateNote, setDateNote] = useState<string | null>(null);
  const [dating, setDating] = useState(false);
  const dateSeq = useRef(0);
  const goToDate = useCallback(
    async (picked: Date) => {
      const day = new Date(picked.getFullYear(), picked.getMonth(), picked.getDate());
      const seq = ++dateSeq.current;
      setDateNote(null);
      setDating(true);
      const hit = await messenger.loadDay(id, +day);
      if (seq !== dateSeq.current) return; // closed, another chat or another date meanwhile
      setDating(false);
      if (!hit) return setDateNote(t('search.date.failed'));
      if (hit === 'none') return setDateNote(t('search.date.none', {date: fullDate(day)}));
      const at = new Date(hit.createdAt);
      if (at.toDateString() !== day.toDateString())
        setDateNote(t('search.date.next', {date: fullDate(day), next: fullDate(at)}));
      setTimeout(() => seq === dateSeq.current && jump.current(hit.id, hit.createdAt), SHOW_WAIT);
    },
    [messenger, id],
  );

  const step = useCallback(
    (to: 'older' | 'newer') => {
      if (index < 0) return;
      const next = to === 'older' ? older(index, ids.length) : newer(index, ids.length);
      if (next === index) return;
      moved.current = true;
      place.current = next;
      setCurrent(ids[next]);
    },
    [index, ids],
  );
  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
    setServer(null);
    setFailed(null);
    setCurrent(null);
    dateSeq.current++;
    setDateNote(null);
    setDating(false);
  }, []);
  // Another chat: the search closes. Android's Back closes it first.
  useEffect(close, [id, close]);
  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      close();
      return true;
    });
    return () => sub.remove();
  }, [open, close]);

  // The loaded messages that match: only these bubbles get the search to mark.
  const matched = useMemo(
    () => (local.length ? new Set(local.map(m => m.id)) : NO_IDS),
    [local],
  );
  return {
    open,
    start: useCallback(() => setOpen(true), []),
    close,
    setQuery,
    // What was typed (the bar shows it again after selecting messages hid it).
    typed,
    query,
    matched,
    index,
    total: ids.length,
    step,
    goToDate,
    dateNote,
    dating,
    // Waiting for the panel, with nothing found on the phone yet.
    searching: !!query && online && !answered && failed !== query,
    // Only this phone's messages are searched: offline, or the panel didn't answer.
    phoneOnly: !!query && !answered && (!online || failed === query),
  };
}
export type ChatSearch = ReturnType<typeof useChatSearch>;
