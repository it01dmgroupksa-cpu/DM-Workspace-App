import type {Conversation, Person} from './types';
import {time} from './format';
import {formatDate, t, type StringKey} from './i18n';

// Group info rules shared by the info screen and the new-group step (kept free of React so
// they are tested on their own).

export type Member = {user: string; role: 'admin' | 'member'};

// "Edit group info" (WhatsApp): only admins may change the name, description and picture, as
// every group starts, unless an admin opened it to "All members". A conversation without the
// field (an older panel) counts as only admins: that panel let only admins change the name and
// description, and members lose the picture change there too, so nobody gains a right.
// The panel enforces the same rule.
export const onlyAdminsEdit = (c: Conversation) => c.onlyAdminsEdit !== false;
export const canEditInfo = (c?: Conversation | null) =>
  !!c &&
  c.kind === 'group' &&
  !c.left &&
  (c.role === 'admin' || !onlyAdminsEdit(c));

// Names compared the way the phone's language sorts them (Arabic and English both), ignoring
// case and accents. Hermes has Intl.Collator; plain comparison is the fallback.
let collator: Intl.Collator | null | undefined;
function compareNames(a: string, b: string) {
  if (collator === undefined) {
    try {
      collator = new Intl.Collator(undefined, {sensitivity: 'base', numeric: true});
    } catch {
      collator = null;
    }
  }
  return collator ? collator.compare(a, b) : a < b ? -1 : a > b ? 1 : 0;
}

type People = Map<string, Person> | ((user: string) => Person | undefined);
const nameOf = (people: People, user: string) =>
  (typeof people === 'function' ? people(user) : people.get(user))?.name ||
  user;

// Admins first, then me ("You"), then everyone else; by display name within each. When I'm an
// admin I come first among the admins.
export function sortMembers(members: Member[], me: string, people: People) {
  const rank = (m: Member) =>
    m.role === 'admin' ? (m.user === me ? 0 : 1) : m.user === me ? 2 : 3;
  return [...members].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      compareNames(nameOf(people, a.user), nameOf(people, b.user)) ||
      (a.user < b.user ? -1 : a.user > b.user ? 1 : 0),
  );
}

// The search field shows for groups bigger than this.
export const MEMBER_SEARCH_FROM = 8;

// Arabic letters that people type interchangeably (أ إ آ ا, ة ه, ى ي) and the short vowel
// marks are folded, so "احمد" finds "أحمد".
const decompose = (s: string) => {
  try {
    return s.normalize('NFKD');
  } catch {
    return s;
  }
};
const fold = (s: string) =>
  decompose(s.toLowerCase())
    .replace(/[̀-ًͯ-ٰٟـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim();

// Members whose name, title, department or ERP user matches; "you" finds me.
export function filterMembers(
  members: Member[],
  query: string,
  me: string,
  people: People,
) {
  const q = fold(query);
  if (!q) return members;
  return members.filter(m => {
    const p =
      typeof people === 'function' ? people(m.user) : people.get(m.user);
    const fields = [
      p?.name || m.user,
      p?.designation,
      p?.department,
      m.user,
      m.user === me ? 'you' : '',
    ];
    return fields.some(f => !!f && fold(f).includes(q));
  });
}

// Mute choices, as in WhatsApp (their wording's keys in i18n.ts). "Always" is 100 years: the panel stores a time either way.
export const MUTE_CHOICES: readonly {label: StringKey; hours: number}[] = [
  {label: 'mute.8h', hours: 8},
  {label: 'mute.week', hours: 7 * 24},
  {label: 'mute.always', hours: -1},
];
const ALWAYS_HOURS = 100 * 365 * 24;
export const muteUntil = (hours: number, now = Date.now()) =>
  new Date(now + (hours < 0 ? ALWAYS_HOURS : hours) * 3_600_000).toISOString();

// "Muted until 22:30", "Muted until tomorrow 06:30", "Muted until Fri 12 Dec 09:00", or
// "Muted always" for a mute set years ahead. Empty when not muted.
export function mutedLabel(mutedUntil?: string | null, now = new Date()) {
  if (!mutedUntil) return '';
  const until = new Date(mutedUntil);
  if (!(until > now)) return '';
  if (+until - +now > 365 * 24 * 3_600_000) return t('muted.always');
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(until) - day(now)) / 86_400_000);
  const at = time(mutedUntil);
  if (days === 0) return t('muted.until', {when: at});
  if (days === 1) return t('muted.until.tomorrow', {when: at});
  return t('muted.until', {
    when: `${formatDate(until, {weekday: 'short', day: 'numeric', month: 'short'})} ${at}`,
  });
}
