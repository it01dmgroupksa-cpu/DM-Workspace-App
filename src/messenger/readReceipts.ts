import type {Conversation} from './types';

type Row = Pick<Conversation, 'id' | 'unread' | 'readAt' | 'last'> & {mentioned?: boolean};
const time = (at?: string | null) => (at ? +new Date(at) : 0);

// Telling the panel which chats were read, one short wait per chat, tried again after a lost
// connection. Until the panel has it, a chat row it sends still counts those messages as
// unread: keepRead holds on to what this phone knows.
export function createReadReceipts(o: {
  send: (id: string) => Promise<unknown>;
  chat: (id: string) => Row | undefined;
  retryable: (error: unknown) => boolean;
  backoff: (attempt: number) => number;
}) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  function read(id: string, attempt = 0, upTo = time(o.chat(id)?.last?.at)) {
    clearTimeout(timers.get(id));
    timers.set(
      id,
      setTimeout(async () => {
        timers.delete(id);
        const c = o.chat(id);
        // A retry marks everything up to now as read: not once a newer, unseen message is there.
        if (attempt && (!c || c.unread || time(c.last?.at) !== upTo)) return;
        try {
          await o.send(id);
        } catch (error) {
          if (!timers.has(id) && o.retryable(error)) read(id, attempt + 1, upTo);
        }
      }, attempt ? o.backoff(attempt) : 400),
    );
  }

  // The panel's row `next` for a chat this phone has as `old`. Everything in it was read here, but
  // the panel doesn't know yet: it stays read, and the panel is told (again).
  function keepRead<T extends Row>(old: Row | undefined, next: T): T {
    if (!old?.readAt || !next.unread || time(next.readAt) >= time(old.readAt)) return next;
    if (time(next.last?.at) > time(old.readAt)) return next; // something newer came
    if (!timers.has(next.id)) read(next.id, 0, time(next.last?.at));
    return {...next, unread: 0, mentioned: false, readAt: old.readAt};
  }

  function stop() {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  }
  return {read, keepRead, stop};
}
