import {I18nManager, Platform, Settings, type TextStyle, type ViewStyle} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

// Messenger's wording in English and Arabic, and its right-to-left layout.
//
// Messenger follows the phone's preferred language: Arabic shows Arabic text laid out right to
// left; anything else shows English as before. Only Messenger changes: the ERP screens stay
// English and left to right. The app itself stays left to right (Android's manifest has no
// supportsRtl and the iPhone app has only an English localisation, so React Native never
// flips it); Messenger's own views get `direction: 'rtl'` instead (dirStyle), which Yoga
// applies to rows, start/end margins and paddings, and the text inside. Physical left/right
// values don't flip, so Messenger uses start/end where the side matters.
//
// The language is read once: changing the phone's language restarts the app on both systems.
// Messenger's own menu can also set it apart from the phone's (Language: Phone, English,
// العربية), kept on the phone; the app reloads to apply it.

export type Lang = 'en' | 'ar';

// The phone's preferred language as a BCP 47 tag ("ar-SA", "en_US").
function phoneLocale(): string {
  try {
    if (Platform.OS === 'ios') {
      // The phone's (or the app's own) language list from the iPhone's settings. NSLocale would
      // give the app's localisation, which is English only.
      const languages = Settings.get('AppleLanguages');
      if (Array.isArray(languages) && languages[0]) return String(languages[0]);
      const locale = Settings.get('AppleLocale');
      if (locale) return String(locale);
    } else {
      const found = I18nManager.getConstants().localeIdentifier;
      if (found) return String(found);
    }
  } catch {
    /* fall through */
  }
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale || 'en';
  } catch {
    return 'en';
  }
}
export const languageOfLocale = (locale: string): Lang =>
  /^ar(?:[-_]|$)/i.test(String(locale || '').trim()) ? 'ar' : 'en';

// Tests run in English (they read the English wording); a test can switch with
// setLanguageForTests.
// The person's own choice, or 'phone' to follow the phone. iPhone reads it at once (its
// settings store is synchronous); Android a moment after start, before Messenger opens.
export type LanguageChoice = 'phone' | Lang;
const CHOICE_KEY = 'dm.messenger.language';
const isChoice = (v: unknown): v is LanguageChoice => v === 'phone' || v === 'en' || v === 'ar';
let choice: LanguageChoice = 'phone';
const testing = typeof process !== 'undefined' && process.env.NODE_ENV === 'test';
if (!testing && Platform.OS === 'ios') {
  try {
    const saved = Settings.get(CHOICE_KEY);
    if (isChoice(saved)) choice = saved;
  } catch {
    /* the phone's language */
  }
}
let lang: Lang = testing
  ? 'en'
  : choice === 'phone'
  ? languageOfLocale(phoneLocale())
  : choice;
if (!testing && Platform.OS !== 'ios')
  AsyncStorage.getItem(CHOICE_KEY)
    .then(saved => {
      if (!isChoice(saved) || saved === 'phone') return;
      choice = saved;
      lang = saved;
    })
    .catch(() => {});
export const languageChoice = () => choice;
// Saves the choice; the caller reloads the app so every screen takes it.
export async function setLanguageChoice(next: LanguageChoice) {
  choice = next;
  if (Platform.OS === 'ios') Settings.set({[CHOICE_KEY]: next});
  else await AsyncStorage.setItem(CHOICE_KEY, next).catch(() => {});
}

export const language = (): Lang => lang;
export const isRTL = () => lang === 'ar';
export function setLanguageForTests(next: Lang) {
  lang = next;
}

// ---- layout ----

const RTL: ViewStyle = {direction: 'rtl'};
// On the root view of every Messenger screen, sheet and overlay (a Modal starts a new window).
export const dirStyle = (): ViewStyle | undefined => (lang === 'ar' ? RTL : undefined);
const MIRROR: ViewStyle & TextStyle = {transform: [{scaleX: -1}]};
// For an icon that points (back, send, reply): it faces the other way in Arabic.
export const mirror = () => (lang === 'ar' ? MIRROR : undefined);
// An icon name that points along the line ("chevron-forward" on a row that opens more), for
// the other way in Arabic.
const FLIP: Record<string, string> = {
  'arrow-back': 'arrow-forward',
  'arrow-forward': 'arrow-back',
  'chevron-back': 'chevron-forward',
  'chevron-forward': 'chevron-back',
};
export const flipIcon = <T extends string>(name: T): T =>
  lang === 'ar' && FLIP[name] ? (FLIP[name] as T) : name;
// Inside a right-to-left view React Native swaps textAlign left and right (on both systems),
// so 'left' means the start of the line and 'right' its end. Text that must sit on a physical
// side (a message's own direction) asks with this.
export const physicalAlign = (side: 'left' | 'right'): 'left' | 'right' =>
  lang === 'ar' ? (side === 'left' ? 'right' : 'left') : side;
// Text inputs don't swap: their textAlign is physical. The empty box follows the language.
export const inputAlign = (rtlText: boolean | null): 'left' | 'right' =>
  rtlText === null ? (lang === 'ar' ? 'right' : 'left') : rtlText ? 'right' : 'left';
// A text field's alignment in Arabic, by the first letter of what is typed (an empty field
// starts at the right). English keeps the system's own, as before.
const FIELD_LEFT: TextStyle = {textAlign: 'left'};
const FIELD_RIGHT: TextStyle = {textAlign: 'right'};
const RTL_LETTER = /[֐-ࣿיִ-﷿ﹰ-ﻼ]/;
export function fieldAlign(text?: string | null): TextStyle | undefined {
  if (lang !== 'ar') return undefined;
  const first = /\p{L}/u.exec(text || '');
  return first && !RTL_LETTER.test(first[0]) ? FIELD_LEFT : FIELD_RIGHT;
}
// 1 in English (start is left), -1 in Arabic: for gestures and moves measured in screen x.
export const startSign = () => (lang === 'ar' ? -1 : 1);
// A tap at x on a bar of the given width, as the share of the way from its start.
export const fromStart = (x: number, width: number) => {
  const f = Math.max(0, Math.min(1, x / (width || 1)));
  return lang === 'ar' ? 1 - f : f;
};

// ---- numbers and dates ----

// Western digits in Arabic too, as the app has always shown them.
const LATIN = /[٠-٩۰-۹]/g;
export const latinDigits = (s: string) =>
  s.replace(LATIN, d => String((d.charCodeAt(0) - (d >= '۰' ? 0x06f0 : 0x0660)) % 10));
// The locale for Intl / toLocale…: the phone's own in English (as before), Arabic with Western
// digits in Arabic.
export const dateLocale = (): string[] => (lang === 'ar' ? ['ar-u-nu-latn', 'ar'] : []);
export function formatTime(d: Date, options: Intl.DateTimeFormatOptions) {
  return latinDigits(d.toLocaleTimeString(dateLocale(), options));
}
export function formatDate(d: Date, options: Intl.DateTimeFormatOptions) {
  return latinDigits(d.toLocaleDateString(dateLocale(), options));
}

// ---- wording ----

type Params = Record<string, string | number>;
type Text = string | ((p: Params) => string);

const n = (p: Params) => Number(p.n) || 0;
// English: one / other.
const en = (one: string, other: string) => (p: Params) => (n(p) === 1 ? one : other);
// Arabic: zero, one, two, few (3–10), many (11–99) and other (100, 101, 102…), as CLDR. Zero
// falls back to other.
const ar =
  (f: {zero?: string; one: string; two: string; few: string; many: string; other: string}) =>
  (p: Params) => {
    const x = n(p);
    const r = x % 100;
    if (x === 0) return f.zero ?? f.other;
    if (x === 1) return f.one;
    if (x === 2) return f.two;
    if (r >= 3 && r <= 10) return f.few;
    if (r >= 11 && r <= 99) return f.many;
    return f.other;
  };

const S = {
  // ---- common ----
  'app.name': ['Messenger', 'مراسلة درر'],
  cancel: ['Cancel', 'إلغاء'],
  back: ['Back', 'رجوع'],
  close: ['Close', 'إغلاق'],
  you: ['You', 'أنت'],
  send: ['Send', 'إرسال'],
  retry: ['Retry', 'إعادة المحاولة'],
  'try.again': ['Try again', 'حاول مرة أخرى'],
  ok: ['OK', 'حسناً'],
  open: ['Open', 'فتح'],
  clear: ['Clear', 'مسح'],
  delete: ['Delete', 'حذف'],
  copy: ['Copy', 'نسخ'],
  'copy.all': ['Copy all', 'نسخ الكل'],
  'select.text': ['Select text', 'تحديد النص'],
  'select.text.hint': ['Hold a word, then drag to choose the part you want.', 'اضغط مطولاً على كلمة ثم اسحب لاختيار الجزء المطلوب.'],
  forward: ['Forward', 'إعادة توجيه'],
  reply: ['Reply', 'رد'],
  play: ['Play', 'تشغيل'],
  pause: ['Pause', 'إيقاف مؤقت'],
  stop: ['Stop', 'إيقاف'],
  hide: ['Hide', 'إخفاء'],
  save: ['Save', 'حفظ'],
  edit: ['Edit', 'تعديل'],
  remove: ['Remove', 'إزالة'],
  join: ['Join', 'انضمام'],
  call: ['Call', 'اتصال'],
  done: ['Done', 'تم'],
  next: ['Next', 'التالي'],
  'more.options': ['More options', 'خيارات إضافية'],
  'clear.search': ['Clear search', 'مسح البحث'],
  'not.now': ['Not now', 'ليس الآن'],
  'open.settings': ['Open Settings', 'فتح الإعدادات'],
  'list.sep': [', ', '، '],
  'name.and': ['{a} and {b}', '{a} و{b}'],

  // ---- kinds of message ----
  photo: ['Photo', 'صورة'],
  video: ['Video', 'فيديو'],
  file: ['File', 'ملف'],
  sticker: ['Sticker', 'ملصق'],
  attachment: ['Attachment', 'مرفق'],
  location: ['Location', 'الموقع'],
  poll: ['Poll', 'استطلاع'],
  'voice.message': ['Voice message', 'رسالة صوتية'],
  'deleted.message': ['Deleted message', 'رسالة محذوفة'],
  'message.deleted': ['This message was deleted', 'تم حذف هذه الرسالة'],
  'preview.sticker': ['🖼️ Sticker', '🖼️ ملصق'],
  'preview.voice': ['🎤 Voice message', '🎤 رسالة صوتية'],
  'preview.location': ['📍 Location', '📍 الموقع'],
  'preview.poll': ['📊 Poll: {q}', '📊 استطلاع: {q}'],
  'group.created': ['Group created', 'تم إنشاء المجموعة'],

  // ---- dates and people (format.ts) ----
  today: ['Today', 'اليوم'],
  yesterday: ['Yesterday', 'أمس'],
  'assistant.name': ['Durar Assistant', 'مساعد درر'],
  'assistant.role': ['CEO assistant', 'مساعد الرئيس التنفيذي'],
  'notes.title': ['You (notes)', 'أنت (ملاحظات)'],
  online: ['online', 'متصل الآن'],
  'last.seen': ['last seen {when}', 'آخر ظهور {when}'],
  typing: ['typing…', 'جارٍ الكتابة…'],
  'typing.one': ['{name} is typing…', '{name} يكتب…'],
  'typing.two': ['{a} and {b} are typing…', '{a} و{b} يكتبان…'],
  'typing.many': [
    '{n} people are typing…',
    ar({one: '{n} يكتب…', two: '{n} يكتبان…', few: '{n} أشخاص يكتبون…', many: '{n} شخصاً يكتبون…', other: '{n} شخص يكتبون…'}),
  ],
  'typing.list': ['{names} typing…', '{names} يكتبون…'],
  'sys.created': ['{who} created the group "{title}"', '{who} أنشأ المجموعة "{title}"'],
  'sys.created.you': ['You created the group "{title}"', 'أنشأتَ المجموعة "{title}"'],
  'sys.renamed': ['{who} renamed the group to "{title}"', '{who} غيّر اسم المجموعة إلى "{title}"'],
  'sys.renamed.you': ['You renamed the group to "{title}"', 'غيّرتَ اسم المجموعة إلى "{title}"'],
  'sys.added': ['{who} added {users}', '{who} أضاف {users}'],
  'sys.added.you': ['You added {users}', 'أضفتَ {users}'],
  'sys.added.me': ['{who} added You', '{who} أضافك'],
  'sys.removed': ['{who} removed {users}', '{who} أزال {users}'],
  'sys.removed.you': ['You removed {users}', 'أزلتَ {users}'],
  'sys.removed.me': ['{who} removed You', '{who} أزالك'],
  'sys.left': ['{who} left', '{who} غادر'],
  'sys.left.you': ['You left', 'غادرتَ'],
  'sys.pinned': ['{who} pinned a message', '{who} ثبّت رسالة'],
  'sys.pinned.you': ['You pinned a message', 'ثبّتَّ رسالة'],
  'call.video': ['Video call', 'مكالمة فيديو'],
  'call.voice': ['Voice call', 'مكالمة صوتية'],
  'call.declined': ['Declined', 'مرفوضة'],
  'call.busy': ['Busy', 'مشغول'],
  'call.no.answer': ['No answer', 'لا يوجد رد'],
  'call.missed.video.from': ['Missed video call from {who}', 'مكالمة فيديو فائتة من {who}'],
  'call.missed.voice.from': ['Missed voice call from {who}', 'مكالمة صوتية فائتة من {who}'],
  members: [
    en('{n} member', '{n} members'),
    ar({zero: 'لا أعضاء', one: 'عضو واحد', two: 'عضوان', few: '{n} أعضاء', many: '{n} عضواً', other: '{n} عضو'}),
  ],
  messages: [
    en('{n} message', '{n} messages'),
    ar({one: 'رسالة واحدة', two: 'رسالتان', few: '{n} رسائل', many: '{n} رسالة', other: '{n} رسالة'}),
  ],
  'x.of.y': ['{i} of {n}', '{i} من {n}'],
  selected: ['{n} selected', 'تم تحديد {n}'],

  // ---- chat list (ChatsScreen) ----
  chats: ['Chats', 'الدردشات'],
  calls: ['Calls', 'المكالمات'],
  services: ['Services', 'الخدمات'],
  'services.unread': ['Services, {n} unread', 'الخدمات، {n} غير مقروءة'],
  'services.requests.about': ['Materials, repairs, vehicle work, IT and more', 'مواد وصيانة وأعمال المركبات وتقنية المعلومات وغيرها'],
  'services.requests.about.noit': ['Materials, repairs, vehicle work and more', 'مواد وصيانة وأعمال المركبات وغيرها'],
  'services.requests.mine': ['My requests', 'طلباتي'],
  'services.assistant.about': ['Reports and commands. Type /help to see them.', 'التقارير والأوامر. اكتب /help لعرضها.'],
  'services.open': ['Open', 'فتح'],
  'services.none': ['No services yet.', 'لا توجد خدمات بعد.'],
  archived: ['Archived', 'المؤرشفة'],
  contacts: ['Contacts', 'جهات الاتصال'],
  'messages.title': ['Messages', 'الرسائل'],
  'filter.all': ['All', 'الكل'],
  'filter.unread': ['Unread', 'غير المقروءة'],
  'filter.groups': ['Groups', 'المجموعات'],
  'group.no.longer.member': ["You're no longer in this group.", 'لم تعد عضواً في هذه المجموعة.'],
  'chats.keeps.trying': [
    'Messenger keeps trying by itself and opens as soon as it can.',
    'تواصل مراسلة درر المحاولة تلقائياً وستفتح فور تمكّنها من ذلك.',
  ],
  'mark.read': ['Mark as read', 'تعليم كمقروءة'],
  'mark.unread': ['Mark as unread', 'تعليم كغير مقروءة'],
  'marked.unread': ['Marked as unread', 'معلّمة كغير مقروءة'],
  'chat.pin': ['Pin chat', 'تثبيت المحادثة'],
  'chat.unpin': ['Unpin chat', 'إلغاء تثبيت المحادثة'],
  'chat.archive': ['Archive chat', 'أرشفة المحادثة'],
  'chat.unarchive': ['Unarchive chat', 'إلغاء أرشفة المحادثة'],
  unmute: ['Unmute', 'إلغاء الكتم'],
  'mute.8h': ['Mute for 8 hours', 'كتم لمدة 8 ساعات'],
  'mute.week': ['Mute for 1 week', 'كتم لمدة أسبوع'],
  'mute.always': ['Mute always', 'كتم دائماً'],
  'muted.always': ['Muted always', 'مكتومة دائماً'],
  'muted.until': ['Muted until {when}', 'مكتومة حتى {when}'],
  'muted.until.tomorrow': ['Muted until tomorrow {when}', 'مكتومة حتى الغد {when}'],
  'clear.messages': ['Clear messages', 'مسح الرسائل'],
  'clear.messages.q': ['Clear messages?', 'مسح الرسائل؟'],
  'clear.messages.body': ['Messages are removed for you only.', 'ستُحذف الرسائل لديك فقط.'],
  blocked: ['Blocked', 'محظور'],
  'message.hidden': ['Message hidden', 'رسالة مخفية'],
  'scrolls.top': ['Scrolls to the top', 'ينتقل إلى أعلى القائمة'],
  'calls.missed.label': ['Calls, {n} missed', 'المكالمات، {n} فائتة'],
  'chats.search': ['Search chats, people and messages', 'ابحث في الدردشات والأشخاص والرسائل'],
  'archived.label': ['Archived, {n} unread', 'المؤرشفة، {n} غير مقروءة'],
  'contact.label': ['Contact: {name}', 'جهة اتصال: {name}'],
  'search.phone.only': ['Showing messages on this phone', 'تُعرض الرسائل الموجودة على هذا الهاتف'],
  'searching.messages': ['Searching messages…', 'جارٍ البحث في الرسائل…'],
  'search.nothing': ['No chats, people or messages found.', 'لم يُعثر على دردشات أو أشخاص أو رسائل.'],
  'no.archived': ['No archived chats.', 'لا توجد دردشات مؤرشفة.'],
  'no.unread': ['No unread chats.', 'لا توجد دردشات غير مقروءة.'],
  'no.groups': ['No groups yet.', 'لا توجد مجموعات بعد.'],
  'no.chats': ['No chats yet', 'لا توجد دردشات بعد'],
  'no.chats.hint': ['Message a colleague or start a group.', 'راسل زميلاً أو أنشئ مجموعة.'],
  'start.chat': ['Start a chat', 'ابدأ دردشة'],
  'new.chat': ['New chat', 'دردشة جديدة'],
  'new.group': ['New group', 'مجموعة جديدة'],
  // ---- broadcast lists ----
  'broadcast.lists': ['Broadcast lists', 'قوائم البث'],
  'new.broadcast': ['New broadcast list', 'قائمة بث جديدة'],
  'broadcast.edit': ['Edit broadcast list', 'تعديل قائمة البث'],
  'broadcast.name': ['List name', 'اسم القائمة'],
  'broadcast.name.needed': ['Give the list a name.', 'أدخل اسماً للقائمة.'],
  'broadcast.recipients': [
    en('{n} recipient', '{n} recipients'),
    ar({zero: 'لا مستلمين', one: 'مستلم واحد', two: 'مستلمان', few: '{n} مستلمين', many: '{n} مستلماً', other: '{n} مستلم'}),
  ],
  'broadcast.none': ['You have no broadcast lists yet.', 'ليس لديك قوائم بث بعد.'],
  'broadcast.hint': [
    'Send one message to many people at once. Each person gets it as a private message from you, and only you see their replies.',
    'أرسل رسالة واحدة إلى عدة أشخاص دفعة واحدة. تصل إلى كل شخص كرسالة خاصة منك، وتصلك ردودهم أنت فقط.',
  ],
  'broadcast.empty': [
    'Messages you send here reach each recipient privately, in your chat with them. They can’t see each other.',
    'تصل الرسائل التي ترسلها هنا إلى كل مستلم بشكل خاص، في دردشتك معه. ولا يرى المستلمون بعضهم.',
  ],
  'broadcast.delete.q': ['Delete the list “{name}”?', 'حذف القائمة «{name}»؟'],
  'broadcast.delete.body': ['Messages already sent stay in each chat.', 'تبقى الرسائل المرسلة سابقاً في كل دردشة.'],
  'broadcast.stats': ['Delivered {d} of {n} · Read {r}', 'وصلت {d} من {n} · قُرئت {r}'],
  'broadcast.older': ['Show older', 'عرض الأقدم'],
  'broadcast.discard': ['Discard', 'تجاهل'],
  'call.check': ['Call check', 'فحص المكالمات'],
  'sign.out': ['Sign out', 'تسجيل الخروج'],
  'sign.out.messenger': ['Sign out of Messenger', 'تسجيل الخروج من مراسلة درر'],
  'sign.out.messenger.q': ['Sign out of Messenger?', 'تسجيل الخروج من مراسلة درر؟'],
  'sign.out.unsent': [
    en('1 unsent message will be deleted. ', '{n} unsent messages will be deleted. '),
    ar({
      one: 'ستُحذف رسالة واحدة لم تُرسل. ',
      two: 'ستُحذف رسالتان لم تُرسلا. ',
      few: 'ستُحذف {n} رسائل لم تُرسل. ',
      many: 'ستُحذف {n} رسالة لم تُرسل. ',
      other: 'ستُحذف {n} رسالة لم تُرسل. ',
    }),
  ],
  'sign.out.body': [
    "Your chats are removed from this phone, and you won't get message or call notifications here until you sign in again.",
    'ستُزال دردشاتك من هذا الهاتف، ولن تصلك عليه إشعارات الرسائل أو المكالمات حتى تسجّل الدخول مجدداً.',
  ],
  'swipe.read': ['Read', 'مقروءة'],
  'swipe.unread': ['Unread', 'غير مقروءة'],
  'swipe.archive': ['Archive', 'أرشفة'],
  'swipe.unarchive': ['Unarchive', 'إلغاء الأرشفة'],
  'chat.label': ['Chat: {title}', 'دردشة: {title}'],
  'ticks.sent': ['sent', 'أُرسلت'],
  'ticks.delivered': ['delivered', 'وصلت'],
  'ticks.read': ['read', 'قُرئت'],
  'draft.prefix': ['Draft: ', 'مسودة: '],
  'mentioned.you': ['Mentioned you', 'تمت الإشارة إليك'],

  // ---- a chat (ChatScreen) ----
  'message.unavailable': ['That message is no longer available.', 'لم تعد هذه الرسالة متاحة.'],
  'unread.messages': [
    en('{n} unread message', '{n} unread messages'),
    ar({
      one: 'رسالة واحدة غير مقروءة',
      two: 'رسالتان غير مقروءتين',
      few: '{n} رسائل غير مقروءة',
      many: '{n} رسالة غير مقروءة',
      other: '{n} رسالة غير مقروءة',
    }),
  ],
  'chat.unavailable': ["This chat isn't available.", 'هذه الدردشة غير متاحة.'],
  'agent.status': ['CEO agent · ask anything about the business', 'الوكيل التنفيذي · اسأل عن أي شيء في العمل'],
  'assistant.status': [
    'Type /help to see what it can tell you',
    // The mark before the slash keeps "/help" reading left to right inside the Arabic.
    'اكتب \u200E/help لترى ما يمكنه إخبارك به',
  ],
  // A command in the list shown while "/..." is typed in the Durar Assistant chat (CommandSuggestions).
  'command.label': ['Use {command}: {about}', 'استخدم {command}: {about}'],
  'you.blocked': [
    'You blocked {name}. Unblock them in contact info to send messages.',
    'لقد حظرت {name}. ألغِ الحظر من معلومات جهة الاتصال لإرسال الرسائل.',
  ],
  'no.longer.member': ["You're no longer a member of this group.", 'لم تعد عضواً في هذه المجموعة.'],
  'only.admins.send': ['Only admins can send messages.', 'يمكن للمشرفين فقط إرسال الرسائل.'],
  'call.join.video.q': ['Join the video call in {name}?', 'الانضمام إلى مكالمة الفيديو في {name}؟'],
  'call.join.voice.q': ['Join the voice call in {name}?', 'الانضمام إلى المكالمة الصوتية في {name}؟'],
  'call.start.video.q': ['Start a video call {name}?', 'بدء مكالمة فيديو مع {name}؟'],
  'call.start.video.group.q': ['Start a video call the group {name}?', 'بدء مكالمة فيديو مع مجموعة {name}؟'],
  'call.start.voice.q': ['Call {name}?', 'الاتصال بـ {name}؟'],
  'call.start.voice.group.q': ['Call the group {name}?', 'الاتصال بمجموعة {name}؟'],
  'favourites.add': ['Add to favourites', 'إضافة إلى المفضلة'],
  'favourites.remove': ['Remove from favourites', 'إزالة من المفضلة'],
  'message.copied': ['Message copied', 'تم نسخ الرسالة'],
  'messages.copied': ['Messages copied', 'تم نسخ الرسائل'],
  'delete.everyone': ['Delete for everyone', 'حذف لدى الجميع'],
  'delete.me': ['Delete for me', 'حذف لدي'],
  'delete.messages.q': [
    en('Delete message?', 'Delete {n} messages?'),
    ar({one: 'حذف الرسالة؟', two: 'حذف رسالتين؟', few: 'حذف {n} رسائل؟', many: 'حذف {n} رسالة؟', other: 'حذف {n} رسالة؟'}),
  ],
  'forward.whatsapp': ['Forward to WhatsApp', 'إعادة التوجيه إلى واتساب'],
  'message.pin': ['Pin message', 'تثبيت الرسالة'],
  'message.unpin': ['Unpin message', 'إلغاء تثبيت الرسالة'],
  pin: ['Pin', 'التثبيت'],
  'show.original': ['Show original', 'عرض الأصل'],
  'translate.ar': ['Translate to Arabic', 'ترجمة إلى العربية'],
  'translate.en': ['Translate to English', 'ترجمة إلى الإنجليزية'],
  translate: ['Translate', 'الترجمة'],
  'message.info': ['Message info', 'معلومات الرسالة'],
  report: ['Report', 'إبلاغ'],
  'cancel.selection': ['Cancel selection', 'إلغاء التحديد'],
  'search.chat': ['Search this chat', 'البحث في هذه الدردشة'],
  'callbar.move': [
    'On this call on another device · Tap to move it here',
    'أنت في هذه المكالمة على جهاز آخر · اضغط لنقلها إلى هنا',
  ],
  'callbar.join': ['Call in progress · Tap to join', 'مكالمة جارية · اضغط للانضمام'],
  'pinned.message': ['Pinned message', 'رسالة مثبتة'],
  // ---- group action buttons (ActionBar, TapLogs) ----
  'acts.logs': ['Logs', 'السجل'],
  'acts.read.logs': ['Read logs', 'عرض السجل'],
  'acts.tapped': ['{label} at {time}', '{label} الساعة {time}'],
  'acts.undo': ['Undo', 'تراجع'],
  'acts.undone': ['Undone', 'تم التراجع'],
  'acts.admins.only': ["Only this group's admins see these taps.", 'يرى مشرفو هذه المجموعة فقط هذه السجلات.'],
  'acts.today': ['Today', 'اليوم'],
  'bio.title': ['Biometric', 'البصمة'],
  'bio.read': ['Biometric punches', 'بصمات الحضور'],
  'bio.hint': ["Saudi time. Only this group's admins see these punches.", 'بتوقيت السعودية. يرى مشرفو هذه المجموعة فقط هذه البصمات.'],
  'bio.none': ['No punches this day.', 'لا توجد بصمات في هذا اليوم.'],
  'bio.people': ['People', 'أشخاص'],
  'bio.punches': ['Punches', 'بصمات'],
  'bio.in': ['In', 'دخول'],
  'bio.out': ['Out', 'خروج'],
  'bio.refresh': ['Refresh', 'تحديث'],
  'acts.prev.day': ['Previous day', 'اليوم السابق'],
  'acts.next.day': ['Next day', 'اليوم التالي'],
  'acts.copy': ['Copy', 'نسخ'],
  'acts.copied': ['Copied. Paste it into Excel.', 'تم النسخ. الصقه في Excel.'],
  'acts.in': ['In office', 'في المكتب'],
  'acts.prayer': ['At prayer', 'في الصلاة'],
  'acts.out': ['Checked out', 'غادر'],
  'acts.since.in': ['In office since {time}', 'في المكتب منذ {time}'],
  'acts.since.prayer': ['At prayer since {time}', 'في الصلاة منذ {time}'],
  'acts.since.out': ['Checked out at {time}', 'غادر الساعة {time}'],
  'acts.no.in.twice': ["You're already in the office.", 'أنت في المكتب بالفعل.'],
  'acts.no.in.prayer': ["You're out for prayer. Tap Prayer in when you're back.", 'أنت في الصلاة. اضغط عودة من الصلاة عند رجوعك.'],
  'acts.no.out.twice': ["You've already checked out.", 'سجّلت الخروج بالفعل.'],
  'acts.no.out.prayer': ['Tap Prayer in first, then Check out.', 'اضغط عودة من الصلاة أولاً ثم تسجيل الخروج.'],
  'acts.no.check.in.first': ["You're checked out. Check in first.", 'سجّلت الخروج. سجّل الدخول أولاً.'],
  'acts.no.prayer.twice': ["You're already out for prayer.", 'أنت في الصلاة بالفعل.'],
  'acts.no.not.prayer': ["You're not out for prayer.", 'لست في الصلاة.'],
  'acts.none.today': ['No taps this day.', 'لا توجد سجلات في هذا اليوم.'],
  'acts.off': ['Not logged in', 'لم تسجّل بدء الدوام'],
  'acts.logged.in': ['Logged in', 'في الدوام'],
  'acts.break': ['On break', 'في استراحة'],
  'acts.done': ['Logged out', 'انتهى الدوام'],
  'acts.since.logged.in': ['Logged in since {time}', 'في الدوام منذ {time}'],
  'acts.since.break': ['On break since {time}', 'في استراحة منذ {time}'],
  'acts.since.done': ['Logged out at {time}', 'انتهى الدوام الساعة {time}'],
  'acts.no.login.twice': ["You're already logged in.", 'سجّلت بدء الدوام بالفعل.'],
  'acts.no.login.break': ["You're on a break. Tap Break in when you're back.", 'أنت في استراحة. اضغط نهاية الاستراحة عند رجوعك.'],
  'acts.no.done': ["You've logged out for today.", 'سجّلت نهاية الدوام لهذا اليوم.'],
  'acts.no.login.first': ['Log in first.', 'سجّل بدء الدوام أولاً.'],
  'acts.no.break.twice': ["You're already on a break.", 'أنت في استراحة بالفعل.'],
  'acts.no.not.break': ["You're not on a break.", 'لست في استراحة.'],
  'acts.no.logout.break': ['Tap Break in first, then Log out.', 'اضغط نهاية الاستراحة أولاً ثم نهاية الدوام.'],
  'acts.loading': ['Loading…', 'جارٍ التحميل…'],
  'react.with': ['React {emoji}', 'تفاعل بـ {emoji}'],
  'more.reactions': ['More reactions', 'تفاعلات أخرى'],
  'jump.latest': ['Jump to latest', 'الانتقال إلى أحدث الرسائل'],
  'info.played': ['Played {when}', 'شُغّلت {when}'],
  'info.read': ['Read {when}', 'قُرئت {when}'],
  'info.delivered': ['Delivered {when}', 'وصلت {when}'],
  'info.sent': ['Sent', 'أُرسلت'],
  'forward.to': ['Forward to…', 'إعادة توجيه إلى…'],
  'add.message': ['Add a message', 'أضف رسالة'],
  // "<what> forwarded to <chats>": the counts as they read after "توجيه" and "إلى".
  'fwd.messages': [
    en('Message', '{n} messages'),
    ar({one: 'الرسالة', two: 'رسالتين', few: '{n} رسائل', many: '{n} رسالة', other: '{n} رسالة'}),
  ],
  'fwd.chats': [
    en('{n} chat', '{n} chats'),
    ar({one: 'دردشة واحدة', two: 'دردشتين', few: '{n} دردشات', many: '{n} دردشة', other: '{n} دردشة'}),
  ],
  'fwd.done': ['{what} forwarded to {chats}', 'تمت إعادة توجيه {what} إلى {chats}'],
  'fwd.later': [
    "{what} will be forwarded to {chats} when you're online",
    'ستتم إعادة توجيه {what} إلى {chats} عند عودة الاتصال',
  ],
  'fwd.failed': ["Couldn't forward to {names}.", 'تعذّرت إعادة التوجيه إلى {names}.'],
  'fwd.max': ['You can forward to up to {n} chats at once.', 'يمكنك إعادة التوجيه إلى {n} دردشة كحد أقصى في المرة الواحدة.'],

  // ---- a message (Bubble, RichText) ----
  'not.sent': ['Not sent', 'لم تُرسل'],
  'not.sent.dot': ['Not sent.', 'لم تُرسل.'],
  'not.sent.reason': ['Not sent: {reason}', 'لم تُرسل: {reason}'],
  'tap.retry': ['Tap to retry.', 'اضغط لإعادة المحاولة.'],
  sending: ['Sending…', 'جارٍ الإرسال…'],
  'sending.pct': ['Sending {pct}%', 'جارٍ الإرسال {pct}%'],
  'uploading.pct': ['Uploading {pct}% of {size}', 'جارٍ الرفع {pct}% من {size}'],
  'waiting.send': ['Waiting to send · {size}', 'بانتظار الإرسال · {size}'],
  'message.selected': ['Selected message', 'رسالة محددة'],
  'message.select': ['Select message', 'تحديد الرسالة'],
  'sticker.forwarded': ['Forwarded sticker', 'ملصق معاد توجيهه'],
  reactions: ['Reactions', 'التفاعلات'],
  'sent.by.assistant': ['Sent by Durar Assistant', 'أرسلها مساعد درر'],
  forwarded: ['Forwarded', 'معاد توجيهها'],
  download: ['Download', 'التنزيل'],
  'downloads.not.permitted': ['Downloads are not permitted.', 'التنزيل غير مسموح.'],
  'translated.ar': ['Translated to Arabic', 'مترجمة إلى العربية'],
  'translated.en': ['Translated to English', 'مترجمة إلى الإنجليزية'],
  edited: ['edited', 'معدّلة'],
  'whatsapp.message': ['Message on WhatsApp', 'مراسلة عبر واتساب'],
  'copy.number': ['Copy number', 'نسخ الرقم'],
  'send.email': ['Send email', 'إرسال بريد إلكتروني'],
  'copy.email': ['Copy email', 'نسخ البريد الإلكتروني'],

  // ---- the message box (Composer) ----
  'message.placeholder': ['Message', 'رسالة'],
  paste: ['Paste', 'لصق'],
  'paste.failed': ['That picture could not be pasted.', 'تعذّر لصق هذه الصورة.'],
  'paste.photo': ['Paste photo', 'لصق الصورة'],
  camera: ['Camera', 'الكاميرا'],
  'camera.allow': ['Allow camera access to take a photo.', 'اسمح بالوصول إلى الكاميرا لالتقاط صورة.'],
  attach: ['Attach', 'إرفاق'],
  'attach.failed': ['That file could not be opened.', 'تعذّر فتح هذا الملف.'],
  'attach.gallery': ['Photos & videos', 'الصور والفيديوهات'],
  'attach.document': ['Document', 'مستند'],
  'mention.label': ['Mention {name}', 'الإشارة إلى {name}'],
  'mention.all': ['all  ·  notify everyone', 'الجميع  ·  تنبيه الكل'],
  'edit.message': ['Edit message', 'تعديل الرسالة'],
  keyboard: ['Keyboard', 'لوحة المفاتيح'],
  stickers: ['Stickers', 'الملصقات'],
  'length.note': [
    'Messages can be up to {max} characters — {cut} cut',
    'يمكن أن تصل الرسالة إلى {max} حرف كحد أقصى — حُذف {cut}',
  ],

  // ---- voice notes (VoiceRecorder, VoicePlayer, NowPlaying) ----
  microphone: ['Microphone', 'الميكروفون'],
  'microphone.off': [
    'Microphone access is off for this app. Turn it on in Settings to record voice messages.',
    'الوصول إلى الميكروفون متوقف لهذا التطبيق. فعّله من الإعدادات لتسجيل الرسائل الصوتية.',
  ],
  'recording.failed': ['Recording could not start.', 'تعذّر بدء التسجيل.'],
  'in.call': ['In a call', 'أثناء مكالمة'],
  'in.call.no.voice': ["You can't record a voice message during a call.", 'لا يمكن تسجيل رسالة صوتية أثناء المكالمة.'],
  'recording.at': ['Recording, {time}', 'جارٍ التسجيل، {time}'],
  'recording.delete': ['Delete recording', 'حذف التسجيل'],
  'recording.resume': ['Resume recording', 'استئناف التسجيل'],
  'recording.pause': ['Pause recording', 'إيقاف التسجيل مؤقتاً'],
  'recording.stop.listen': ['Stop and listen', 'إيقاف والاستماع'],
  'recording.hint': [
    'Release to send, slide left to cancel, slide up to lock',
    'ارفع إصبعك للإرسال، واسحب لليمين للإلغاء، واسحب للأعلى للقفل',
  ],
  'hold.record': ['Hold to record, release to send', 'اضغط مطولاً للتسجيل وارفع إصبعك للإرسال'],
  'slide.cancel': ['Slide to cancel', 'اسحب للإلغاء'],
  'time.left': ['{time} left', 'متبقٍ {time}'],
  'voice.limit': [
    'Voice messages can be up to {n} minutes. {time} left.',
    ar({
      one: 'يمكن أن تصل الرسالة الصوتية إلى دقيقة واحدة. متبقٍ {time}.',
      two: 'يمكن أن تصل الرسالة الصوتية إلى دقيقتين. متبقٍ {time}.',
      few: 'يمكن أن تصل الرسالة الصوتية إلى {n} دقائق. متبقٍ {time}.',
      many: 'يمكن أن تصل الرسالة الصوتية إلى {n} دقيقة. متبقٍ {time}.',
      other: 'يمكن أن تصل الرسالة الصوتية إلى {n} دقيقة. متبقٍ {time}.',
    }),
  ],
  'voice.record': ['Record voice message', 'تسجيل رسالة صوتية'],
  'voice.send': ['Send voice message', 'إرسال الرسالة الصوتية'],
  'voice.delete': ['Delete voice message', 'حذف الرسالة الصوتية'],
  'voice.listen': ['Listen to the voice message', 'الاستماع إلى الرسالة الصوتية'],
  'voice.play': ['Play voice message', 'تشغيل الرسالة الصوتية'],
  'voice.played': ['Played', 'تم تشغيلها'],
  'voice.not.played': ['Not played yet', 'لم يتم تشغيلها بعد'],
  'voice.cant.play': ["Couldn't play", 'تعذّر التشغيل'],
  'voice.playing': ['Voice message playing', 'رسالة صوتية قيد التشغيل'],
  position: ['Position', 'الموضع'],
  'playback.speed': ['Playback speed', 'سرعة التشغيل'],
  'play.speaker': ['Play on the speaker', 'التشغيل عبر مكبر الصوت'],
  'play.earpiece': ['Play through the earpiece', 'التشغيل عبر سماعة الأذن'],

  // ---- connection (ConnectionBar) ----
  'conn.offline': ['No internet connection.', 'لا يوجد اتصال بالإنترنت.'],
  'conn.saved': ['Showing saved messages.', 'تُعرض الرسائل المحفوظة.'],
  'conn.queued': [
    en("1 message will send when you're back.", "{n} messages will send when you're back."),
    ar({
      one: 'ستُرسل رسالة واحدة عند عودة الاتصال.',
      two: 'ستُرسل رسالتان عند عودة الاتصال.',
      few: 'ستُرسل {n} رسائل عند عودة الاتصال.',
      many: 'ستُرسل {n} رسالة عند عودة الاتصال.',
      other: 'ستُرسل {n} رسالة عند عودة الاتصال.',
    }),
  ],
  'conn.unreachable': [
    'Messenger is unreachable. Retrying… Showing saved messages.',
    'تعذّر الوصول إلى مراسلة درر. جارٍ إعادة المحاولة… تُعرض الرسائل المحفوظة.',
  ],
  'conn.connecting': ['Connecting…', 'جارٍ الاتصال…'],
  'conn.sending': [
    en('Sending 1 message…', 'Sending {n} messages…'),
    ar({
      one: 'جارٍ إرسال رسالة واحدة…',
      two: 'جارٍ إرسال رسالتين…',
      few: 'جارٍ إرسال {n} رسائل…',
      many: 'جارٍ إرسال {n} رسالة…',
      other: 'جارٍ إرسال {n} رسالة…',
    }),
  ],
  'conn.syncing': ['Syncing messages…', 'جارٍ مزامنة الرسائل…'],

  // ---- contact and group info (InfoScreen) ----
  'group.info': ['Group info', 'معلومات المجموعة'],
  'contact.info': ['Contact info', 'معلومات جهة الاتصال'],
  group: ['Group', 'مجموعة'],
  'members.title': ['Members', 'الأعضاء'],
  admin: ['Admin', 'مشرف'],
  'group.admin': ['Group admin', 'مشرف المجموعة'],
  block: ['Block', 'حظر'],
  unblock: ['Unblock', 'إلغاء الحظر'],
  'block.person': ['Block {name}', 'حظر {name}'],
  'unblock.person': ['Unblock {name}', 'إلغاء حظر {name}'],
  'report.person': ['Report {name}', 'الإبلاغ عن {name}'],
  'block.q': ['Block {name}?', 'حظر {name}؟'],
  'block.body': [
    "You won't see messages from {name} in any chat, their calls won't ring, and you won't get notifications from this chat. HR is told about the block. You can unblock them here at any time.",
    'لن ترى رسائل {name} في أي دردشة، ولن ترنّ مكالماته، ولن تصلك إشعارات من هذه الدردشة. سيُبلَّغ قسم الموارد البشرية بالحظر. يمكنك إلغاء الحظر من هنا في أي وقت.',
  ],
  'group.picture': ['Group picture', 'صورة المجموعة'],
  'group.picture.failed': ['The picture could not be set.', 'تعذّر تعيين الصورة.'],
  'change.group.picture': ['Change group picture', 'تغيير صورة المجموعة'],
  'choose.gallery': ['Choose from gallery', 'اختيار من المعرض'],
  'remove.picture': ['Remove picture', 'إزالة الصورة'],
  'exit.group': ['Exit group', 'مغادرة المجموعة'],
  'exit.group.q': ['Exit group?', 'مغادرة المجموعة؟'],
  exit: ['Exit', 'مغادرة'],
  'message.person': ['Message {name}', 'مراسلة {name}'],
  'view.contact.info': ['View contact info', 'عرض معلومات جهة الاتصال'],
  'dismiss.admin': ['Dismiss as admin', 'إلغاء الإشراف'],
  'make.admin': ['Make group admin', 'تعيين كمشرف للمجموعة'],
  'remove.person': ['Remove {name}', 'إزالة {name}'],
  'remove.person.q': ['Remove {name}?', 'إزالة {name}؟'],
  'all.members': ['All members', 'جميع الأعضاء'],
  'only.admins': ['Only admins', 'المشرفون فقط'],
  'edit.group.info': ['Edit group info', 'تعديل معلومات المجموعة'],
  'edit.group.info.who': [
    "Who can change this group's name, description and picture",
    'من يمكنه تغيير اسم المجموعة ووصفها وصورتها',
  ],
  'edit.group.info.what': ['name, description and picture', 'الاسم والوصف والصورة'],
  'only.admins.edit': ["Only admins can edit this group's info", 'يمكن للمشرفين فقط تعديل معلومات هذه المجموعة'],
  'mute.notifications': ['Mute notifications', 'كتم الإشعارات'],
  'unmute.notifications': ['Unmute notifications', 'إلغاء كتم الإشعارات'],
  'mute.private': ["Other members won't know that you muted this chat.", 'لن يعرف الأعضاء الآخرون أنك كتمت هذه الدردشة.'],
  'add.group.description': ['Add a group description', 'أضف وصفاً للمجموعة'],
  'group.settings': ['Group settings', 'إعدادات المجموعة'],
  'only.admins.send.setting': ['Only admins can send messages', 'يمكن للمشرفين فقط إرسال الرسائل'],
  'search.members': ['Search members', 'البحث في الأعضاء'],
  'add.members': ['Add members', 'إضافة أعضاء'],
  'no.members.match': ['No members match "{q}"', 'لا يوجد أعضاء يطابقون "{q}"'],
  'field.group.name': ['group name', 'اسم المجموعة'],
  'field.description': ['description', 'الوصف'],
  'field.empty': ["The {field} can't be empty.", 'لا يمكن ترك {field} فارغاً.'],
  'field.not.saved': ['The {field} could not be saved.', 'تعذّر حفظ {field}.'],
  'field.edit': ['Edit {field}', 'تعديل {field}'],
  'field.save': ['Save {field}', 'حفظ {field}'],
  'field.cancel': ['Cancel editing {field}', 'إلغاء تعديل {field}'],

  // ---- Messenger's sign-in (SignInScreen; session.tsx's own messages, see knownText) ----
  'signin.intro': [
    'Sign in with your ERP username and password. Messenger stays signed in for {n} days, even when you sign out of the other tabs.',
    'سجّل الدخول باسم المستخدم وكلمة المرور الخاصين بـ ERP. تبقى مراسلة درر مسجّلة الدخول لمدة {n} يوماً، حتى إذا سجّلت الخروج من التبويبات الأخرى.',
  ],
  'signin.who': ['For DM Group employees. Accounts are provided by HR.', 'لموظفي مجموعة DM. تُوفَّر الحسابات من قِبل الموارد البشرية.'],
  'signin.username': ['Username or email', 'اسم المستخدم أو البريد الإلكتروني'],
  'signin.password': ['Password', 'كلمة المرور'],
  'signin.show.password': ['Show password', 'إظهار كلمة المرور'],
  'signin.hide.password': ['Hide password', 'إخفاء كلمة المرور'],
  'signin.button': ['Sign in to Messenger', 'تسجيل الدخول إلى مراسلة درر'],
  'signin.stays': ['Stays signed in for {days} days', 'يبقى تسجيل الدخول لمدة {days} يومًا'],
  'signin.with': ['Sign in with {method}', 'تسجيل الدخول باستخدام {method}'],
  'signin.enter': ['Enter your username and password.', 'أدخل اسم المستخدم وكلمة المرور.'],
  'signin.failed': ['Sign-in failed. Try again.', 'تعذّر تسجيل الدخول. حاول مرة أخرى.'],
  'signin.password.changed': [
    'Your password has changed since you turned on {method}. Sign in with your new password to turn it on again.',
    'تغيّرت كلمة المرور منذ أن فعّلت {method}. سجّل الدخول بكلمة المرور الجديدة لتفعيله من جديد.',
  ],
  'err.wrong.login': ['Wrong username or password.', 'اسم المستخدم أو كلمة المرور غير صحيحة.'],
  'err.no.session': ["ERP didn't start a session. Try again.", 'لم يبدأ ERP جلسة. حاول مرة أخرى.'],
  'err.not.allowed': [
    "Messenger isn't turned on for your account. Ask HR to allow the chat module.",
    'مراسلة درر غير مفعّلة لحسابك. اطلب من الموارد البشرية تفعيل وحدة الدردشة.',
  ],
  'err.not.allowed.anymore': ["Messenger isn't turned on for your account anymore.", 'لم تعد مراسلة درر مفعّلة لحسابك.'],
  'err.no.connection': ['No connection. Check your network.', 'لا يوجد اتصال. تحقق من الشبكة.'],
  'err.session.ended': ['Your Messenger sign-in ended. Sign in again.', 'انتهت جلسة مراسلة درر. سجّل الدخول مجدداً.'],
  'err.request.failed': ['Messenger request failed', 'تعذّر إكمال الطلب'],
  'err.needs.code': ['It needs your authenticator code.', 'يتطلب رمز تطبيق المصادقة.'],
  'err.no.connection.short': ['No connection.', 'لا يوجد اتصال.'],
  'err.code.failed': ["The authenticator code didn't work for it.", 'لم ينجح رمز المصادقة معها.'],
  'err.no.chat.access': [
    'Your account has no chat access. Ask HR to allow the chat module.',
    'لا يملك حسابك صلاحية الدردشة. اطلب من الموارد البشرية تفعيل وحدة الدردشة.',
  ],
  'err.something': ['Something went wrong.', 'حدث خطأ ما.'],
  'notice.monthly': [
    'For security, Messenger asks for your password every {n} days. Sign in again.',
    'حفاظاً على الأمان، تطلب مراسلة درر كلمة المرور كل {n} يوماً. سجّل الدخول مجدداً.',
  ],
  'notice.not.signed': ["Messenger didn't sign in.", 'لم تسجّل مراسلة درر الدخول.'],

  // ---- new chat or group (NewChatScreen, Picker) ----
  'picture.open.failed': ['The picture could not be opened.', 'تعذّر فتح الصورة.'],
  'group.name.needed': ['Give the group a name.', 'أدخل اسماً للمجموعة.'],
  'group.made.picture.failed': [
    'The group was made, but its picture could not be set. Add it from Group info.',
    'أُنشئت المجموعة، لكن تعذّر تعيين صورتها. أضفها من معلومات المجموعة.',
  ],
  'group.made.description.failed': [
    'The group was made, but its description could not be set. Add it from Group info.',
    'أُنشئت المجموعة، لكن تعذّر تعيين وصفها. أضفه من معلومات المجموعة.',
  ],
  'group.made.both.failed': [
    'The group was made, but its picture and description could not be set. Add it from Group info.',
    'أُنشئت المجموعة، لكن تعذّر تعيين صورتها ووصفها. أضفهما من معلومات المجموعة.',
  ],
  'choose.another': ['Choose another', 'اختيار صورة أخرى'],
  'add.group.picture': ['Add group picture', 'إضافة صورة للمجموعة'],
  'group.name': ['Group name', 'اسم المجموعة'],
  'group.description': ['Group description', 'وصف المجموعة'],
  'description.optional': ['Description (optional)', 'الوصف (اختياري)'],
  'search.name.department': ['Search name or department', 'ابحث بالاسم أو القسم'],
  'no.one.found': ['No one found.', 'لم يُعثر على أحد.'],

  // ---- media, links and docs (MediaScreen) ----
  'media.links.docs': ['Media, links and docs', 'الوسائط والروابط والمستندات'],
  'media.tab': ['Media', 'الوسائط'],
  'docs.tab': ['Docs', 'المستندات'],
  'links.tab': ['Links', 'الروابط'],
  'media.none': ['No photos or videos', 'لا توجد صور أو فيديوهات'],
  'docs.none': ['No documents', 'لا توجد مستندات'],
  'links.none': ['No links', 'لا توجد روابط'],
  'needs.server.update': ['This needs a Messenger update on the server.', 'يتطلب هذا تحديث مراسلة درر على الخادم.'],
  'check.connection': ['Check your connection.', 'تحقق من الاتصال.'],

  // ---- the Calls tab (CallsList) ----
  'calls.start.video.q': ['Start a video call with {name}?', 'بدء مكالمة فيديو مع {name}؟'],
  'calls.start.video.group.q': ['Start a video call with the group {name}?', 'بدء مكالمة فيديو مع مجموعة {name}؟'],
  'call.fallback': ['Call', 'مكالمة'],
  'calls.load.failed': ['Calls could not load', 'تعذّر تحميل المكالمات'],
  'calls.none': ['No calls yet', 'لا توجد مكالمات بعد'],
  'calls.pull.retry': ['Pull down to try again.', 'اسحب للأسفل لإعادة المحاولة.'],
  'calls.none.hint': ['Call a colleague from their chat.', 'اتصل بزميل من دردشته.'],
  'calls.outgoing.video': ['Outgoing video call', 'مكالمة فيديو صادرة'],
  'calls.outgoing.voice': ['Outgoing voice call', 'مكالمة صوتية صادرة'],
  'calls.incoming.video': ['Incoming video call', 'مكالمة فيديو واردة'],
  'calls.incoming.voice': ['Incoming voice call', 'مكالمة صوتية واردة'],
  'calls.missed.video': ['Missed video call', 'مكالمة فيديو فائتة'],
  'calls.missed.voice': ['Missed voice call', 'مكالمة صوتية فائتة'],
  'calls.count': [
    en('{n} call', '{n} calls'),
    ar({one: 'مكالمة واحدة', two: 'مكالمتان', few: '{n} مكالمات', many: '{n} مكالمة', other: '{n} مكالمة'}),
  ],
  'calls.video.person': ['Video call {name}', 'مكالمة فيديو مع {name}'],
  'calls.voice.person': ['Call {name}', 'الاتصال بـ {name}'],

  // ---- the call check (DiagnosticsScreen) ----
  'diag.title': ['Call check', 'فحص المكالمات'],
  'diag.notifications': ['Notifications', 'الإشعارات'],
  'diag.allowed': ['Allowed.', 'مسموح.'],
  'diag.notifications.off': ["Off: calls and messages can't alert you.", 'متوقفة: لن تنبّهك المكالمات والرسائل.'],
  'diag.notifications.off.ios': [
    "Off: messages can't alert you, and calls may not ring.",
    'متوقفة: لن تنبّهك الرسائل، وقد لا ترن المكالمات.',
  ],
  'diag.turn.on': ['Turn on', 'تفعيل'],
  'diag.open.settings': ['Open settings', 'فتح الإعدادات'],
  'diag.allow': ['Allow', 'سماح'],
  'diag.call.alerts': ['Incoming call alerts', 'تنبيهات المكالمات الواردة'],
  'diag.call.alerts.on': ['Calls pop up on the screen.', 'تظهر المكالمات على الشاشة.'],
  'diag.call.alerts.off': [
    'The "Incoming calls" notifications are turned down, so calls don\'t pop up.',
    'إشعارات "المكالمات الواردة" مخفّضة، لذا لا تظهر المكالمات على الشاشة.',
  ],
  'diag.registered.calls': ['Registered for calls', 'مسجّل لاستقبال المكالمات'],
  'diag.registered.calls.on': ['This phone is registered to receive calls.', 'هذا الهاتف مسجّل لاستقبال المكالمات.'],
  'diag.not.registered': [
    'Not registered yet. Allow notifications, then close and reopen Messenger.',
    'غير مسجّل بعد. اسمح بالإشعارات، ثم أغلق مراسلة درر وافتحها من جديد.',
  ],
  'diag.not.registered.ios': [
    'Not registered yet. Allow notifications, then close and reopen Messenger. (A simulator never registers.)',
    'غير مسجّل بعد. اسمح بالإشعارات، ثم أغلق مراسلة درر وافتحها من جديد. (المحاكي لا يُسجَّل أبداً.)',
  ],
  'diag.ring.mode': ['Ring mode', 'وضع الرنين'],
  'diag.ring.normal': ['Ring: calls make a sound.', 'رنين: تصدر المكالمات صوتاً.'],
  'diag.ring.vibrate': ['Vibrate: calls only vibrate, with no ringtone.', 'اهتزاز: تهتز المكالمات فقط دون نغمة رنين.'],
  'diag.ring.silent': ['Silent: calls make no sound.', 'صامت: لا تصدر المكالمات أي صوت.'],
  'diag.switch.ring': ['Switch to Ring', 'التبديل إلى الرنين'],
  'diag.volume': ['Ringtone volume', 'مستوى صوت الرنين'],
  'diag.volume.level': ['{v} of {max}.', '{v} من {max}.'],
  'diag.volume.low': [' Calls may be hard to hear.', ' قد يصعب سماع المكالمات.'],
  'diag.turn.up': ['Turn up', 'رفع الصوت'],
  'diag.dnd': ['Do Not Disturb', 'عدم الإزعاج'],
  'diag.dnd.on': ['On: calls may be silenced.', 'مفعّل: قد تُكتم المكالمات.'],
  'diag.off': ['Off.', 'متوقف.'],
  'diag.on': ['On.', 'مفعّل.'],
  'diag.full.screen': ['Full-screen calls', 'المكالمات بملء الشاشة'],
  'diag.full.screen.on': ['Calls show full screen on a locked phone.', 'تظهر المكالمات بملء الشاشة والهاتف مقفل.'],
  'diag.full.screen.off': [
    'Off: on a locked phone a call shows only as a small alert.',
    'متوقف: عندما يكون الهاتف مقفلاً تظهر المكالمة كتنبيه صغير فقط.',
  ],
  'diag.background': ['Running in the background', 'العمل في الخلفية'],
  'diag.background.on': [
    'Unrestricted: calls reach this phone with the app closed.',
    'غير مقيّد: تصل المكالمات إلى هذا الهاتف والتطبيق مغلق.',
  ],
  'diag.background.off': [
    'Restricted: the phone may hold calls back while the app is closed.',
    'مقيّد: قد يؤخّر الهاتف المكالمات والتطبيق مغلق.',
  ],
  'diag.background.restricted': [
    'Restricted in battery settings: the phone stops the app in the background, so calls and messages wait until you open it.',
    'مقيّد في إعدادات البطارية: يوقف الهاتف التطبيق في الخلفية، فتنتظر المكالمات والرسائل حتى تفتحه.',
  ],
  'diag.microphone': ['Microphone', 'الميكروفون'],
  'diag.microphone.on': ['Allowed: the other side can hear you.', 'مسموح: يمكن للطرف الآخر سماعك.'],
  'diag.microphone.off': [
    'Not allowed: you can answer, but the other side will not hear you.',
    'غير مسموح: يمكنك الرد، لكن الطرف الآخر لن يسمعك.',
  ],
  'diag.camera': ['Camera', 'الكاميرا'],
  'diag.camera.on': ['Allowed for video calls.', 'مسموحة لمكالمات الفيديو.'],
  'diag.camera.off': ['Not allowed: video calls work as voice only.', 'غير مسموحة: تعمل مكالمات الفيديو كمكالمات صوتية فقط.'],
  'diag.banners': ['Banners and lock screen', 'التنبيهات وشاشة القفل'],
  'diag.banners.off': ['Off: messages arrive without showing on the screen.', 'متوقفة: تصل الرسائل دون أن تظهر على الشاشة.'],
  'diag.banners.on': ['Messages show on the screen.', 'تظهر الرسائل على الشاشة.'],
  'diag.sounds': ['Notification sounds', 'أصوات الإشعارات'],
  'diag.sounds.off': ['Off: messages arrive silently.', 'متوقفة: تصل الرسائل بصمت.'],
  'diag.voip.on': [
    'Calls ring like a phone call, even with the app closed.',
    'ترن المكالمات كمكالمة هاتفية، حتى والتطبيق مغلق.',
  ],
  'diag.registered.messages': ['Registered for messages', 'مسجّل لاستقبال الرسائل'],
  'diag.registered.messages.on': ['This phone gets message notifications.', 'يتلقى هذا الهاتف إشعارات الرسائل.'],
  'diag.needs.update': [
    'The call check needs the latest version of the app on Android.',
    'يتطلب فحص المكالمات أحدث إصدار من التطبيق على أندرويد.',
  ],
  'diag.problems': [
    en('{n} thing can stop calls ringing on this phone.', '{n} things can stop calls ringing on this phone.'),
    ar({
      one: 'أمر واحد قد يمنع رنين المكالمات على هذا الهاتف.',
      two: 'أمران قد يمنعان رنين المكالمات على هذا الهاتف.',
      few: '{n} أمور قد تمنع رنين المكالمات على هذا الهاتف.',
      many: '{n} أمراً قد يمنع رنين المكالمات على هذا الهاتف.',
      other: '{n} أمر قد يمنع رنين المكالمات على هذا الهاتف.',
    }),
  ],
  'diag.ready': ['This phone is ready to ring for calls.', 'هذا الهاتف جاهز لرنين المكالمات.'],
  'diag.fix.label': ['{fix}: {title}', '{fix}: {title}'],
  'diag.ios.note': [
    "Also check that the Ring/Silent switch is on Ring and that no Focus (Do Not Disturb, Sleep) is silencing calls: iOS doesn't let apps read these.",
    'تأكد أيضاً من أن مفتاح الرنين/الصامت على وضع الرنين وأنه لا يوجد وضع تركيز (عدم الإزعاج، النوم) يكتم المكالمات: لا يسمح iOS للتطبيقات بقراءة ذلك.',
  ],
  'diag.try.it': ['Try it', 'جرّبه'],
  'diag.stop.ringtone': ['Stop the ringtone', 'إيقاف نغمة الرنين'],
  'diag.test.ringtone': ['Test ringtone', 'تجربة نغمة الرنين'],
  'diag.test.call.screen': ['Test the call screen', 'تجربة شاشة المكالمة'],
  'diag.test.note': [
    'The test call rings and shows exactly like a real one. Press Answer or Decline to end it. Last ring on this phone: {last}.',
    'ترن المكالمة التجريبية وتظهر تماماً مثل المكالمة الحقيقية. اضغط رد أو رفض لإنهائها. آخر رنين على هذا الهاتف: {last}.',
  ],
  'diag.this.phone': ['This phone', 'هذا الهاتف'],
  'diag.app.version': ['app {v}', 'التطبيق {v}'],
  'diag.reported': [
    'Crashes and call problems are reported automatically, so they can be fixed.',
    'يتم الإبلاغ عن الأعطال ومشاكل المكالمات تلقائياً لإصلاحها.',
  ],
  'diag.recent.steps': ['Recent call steps', 'آخر خطوات المكالمات'],
  'diag.recent.note': [
    "If a call didn't ring, share this with IT: it shows each step this phone saw (push received, ringing, answered…).",
    'إذا لم ترن مكالمة، شارك هذا مع قسم تقنية المعلومات: يعرض كل خطوة رآها هذا الهاتف (استلام الإشعار، الرنين، الرد…).',
  ],
  'diag.nothing.yet': ['Nothing yet. Make a test call above.', 'لا شيء بعد. أجرِ مكالمة تجريبية من الأعلى.'],
  'diag.share.it': ['Share with IT', 'مشاركة مع قسم تقنية المعلومات'],

  // ---- a call (calls.tsx) ----
  'call.ringing': ['Ringing…', 'يرن…'],
  'call.wave': ['Wave call', 'مكالمة Wave'],
  'call.wave.q': [
    'Call {name} on their office phone and Wave app (ext. {ext})?',
    'الاتصال بـ {name} على هاتف المكتب وتطبيق Wave (تحويلة {ext})؟',
  ],
  'call.wave.ringing': ['Ringing Wave · ext. {ext}…', 'يرن Wave · تحويلة {ext}…'],
  'call.calling': ['Calling…', 'جارٍ الاتصال…'],
  'call.connecting': ['Connecting…', 'جارٍ الربط…'],
  'call.reconnecting': ['Reconnecting…', 'جارٍ إعادة الاتصال…'],
  'call.allow.mic': ['Allow microphone access to make calls.', 'اسمح بالوصول إلى الميكروفون لإجراء المكالمات.'],
  'call.already': ["You're already in a call.", 'أنت في مكالمة بالفعل.'],
  'call.start.failed': ["The call couldn't start.", 'تعذّر بدء المكالمة.'],
  'call.answer.unreachable': [
    "Couldn't reach the server to answer. Check your connection.",
    'تعذّر الوصول إلى الخادم للرد. تحقق من الاتصال.',
  ],
  'call.join.failed': ["Couldn't join the call.", 'تعذّر الانضمام إلى المكالمة.'],
  'call.waiting.unreachable': ["Couldn't reach the server. Your call goes on.", 'تعذّر الوصول إلى الخادم. مكالمتك مستمرة.'],
  'call.is.calling': ['{name} is calling', '{name} يتصل بك'],
  'call.is.calling.video': ['{name} is calling · video', '{name} يتصل · فيديو'],
  'call.is.calling.voice': ['{name} is calling · voice', '{name} يتصل · صوتي'],
  'call.connection.failed': ['The call connection failed.', 'فشل اتصال المكالمة.'],
  'call.other.device': ['The call continued on your other device.', 'استمرت المكالمة على جهازك الآخر.'],
  'call.dropped': ['The call dropped. Check your connection.', 'انقطعت المكالمة. تحقق من الاتصال.'],
  'call.everyone.left': ['Everyone else left the call.', 'غادر الجميع المكالمة.'],
  'call.ended': ['Call ended', 'انتهت المكالمة'],
  'call.you.muted': ["You're muted", 'الميكروفون مكتوم'],
  'call.reply.message': ['Reply with a message', 'رد برسالة'],
  'call.reply.1': ["Can't talk now. I'll call you back.", 'لا أستطيع التحدث الآن، سأتصل بك لاحقاً.'],
  'call.reply.2': ["I'm in a meeting.", 'أنا في اجتماع.'],
  'call.reply.3': ["I'll call you in a few minutes.", 'سأتصل بك بعد قليل.'],
  'call.reply.4': ['Can you text me?', 'هل يمكنك مراسلتي؟'],
  'call.rate': ['How was the call?', 'كيف كانت المكالمة؟'],
  'call.rate.good': ['Good', 'جيدة'],
  'call.rate.bad': ['Poor', 'سيئة'],
  'call.rate.thanks': ['Thanks for telling us', 'شكراً لك'],
  'call.rate.why': ['What went wrong?', 'ما المشكلة؟'],
  'call.rate.why.no_sound': ["Couldn't hear", 'لم أسمع'],
  'call.rate.why.echo': ['Echo', 'صدى'],
  'call.rate.why.cut': ['Kept cutting out', 'انقطاع متكرر'],
  'call.rate.why.delay': ['Delay', 'تأخير'],
  'call.weak': ['Weak connection', 'اتصال ضعيف'],
  'update.required': ['Calls need this update. Please update now.', 'المكالمات تحتاج هذا التحديث. يرجى التحديث الآن.'],
  'call.decline': ['Decline', 'رفض'],
  'call.answer': ['Answer', 'رد'],
  'call.end.and.answer': ['End call & answer', 'إنهاء والرد'],
  'call.end.and.answer.label': ['End call and answer', 'إنهاء المكالمة والرد'],
  'call.tap.return': ['Tap to return', 'اضغط للعودة'],
  'call.minimize': ['Minimize call', 'تصغير المكالمة'],
  'call.people.label': ['People: {joined} of {n} joined', 'المشاركون: انضم {joined} من {n}'],
  'call.joined.count': ['{joined} joined · {left} not joined', 'انضم {joined} · لم ينضم {left}'],
  'call.called.count': [
    '{joined} joined · {left} not joined · {n} called',
    'انضم {joined} · لم ينضم {left} · تم الاتصال بـ {n}',
  ],
  'call.end': ['End call', 'إنهاء المكالمة'],
  'call.ring.again': ['Ring again', 'إعادة الرنين'],
  'call.already.ringing': ['They are already ringing or in the call.', 'هاتفهم يرن بالفعل أو أنهم في المكالمة.'],
  'call.ring.failed': ["Couldn't ring them.", 'تعذّر الاتصال بهم.'],
  'call.state.joined': ['In the call', 'في المكالمة'],
  'call.state.missed': ["Didn't answer", 'لم يرد'],
  'call.state.left': ['Left', 'غادر'],
  'call.people.title': ['People in this call', 'المشاركون في هذه المكالمة'],
  'call.ring.everyone.q': ['Ring everyone again?', 'إعادة الرنين للجميع؟'],
  'call.ring.everyone.body': [
    en("{n} person who didn't join will ring again.", "{n} people who didn't join will ring again."),
    ar({
      one: 'سيرن هاتف شخص واحد لم ينضم مرة أخرى.',
      two: 'سيرن هاتفا شخصين لم ينضما مرة أخرى.',
      few: 'سترن هواتف {n} أشخاص لم ينضموا مرة أخرى.',
      many: 'سترن هواتف {n} شخصاً لم ينضموا مرة أخرى.',
      other: 'سترن هواتف {n} شخص لم ينضموا مرة أخرى.',
    }),
  ],
  'call.ring': ['Ring', 'رنين'],
  'call.ring.everyone': ["Ring everyone who didn't join ({n})", 'إعادة الرنين لكل من لم ينضم ({n})'],
  'call.you.suffix': [' (you)', ' (أنت)'],
  'call.ring.person.again': ['Ring {name} again', 'إعادة الرنين لـ {name}'],
  'call.camera': ['Camera', 'الكاميرا'],
  'call.camera.switch.failed': ["Couldn't switch the camera.", 'تعذّر تبديل الكاميرا.'],
  'call.microphone': ['Microphone', 'الميكروفون'],
  'call.allow.camera': ['Allow the camera to share video.', 'اسمح بالوصول إلى الكاميرا لمشاركة الفيديو.'],
  'call.switch.camera': ['Switch camera', 'تبديل الكاميرا'],
  'call.touch.up': ['Touch up', 'تحسين المظهر'],
  'call.speaker': ['Speaker', 'مكبّر الصوت'],

  // ---- notifications the app makes (push.tsx, notificationActions.ts) ----
  'channel.messages': ['Messages', 'الرسائل'],
  'channel.calls': ['Calls', 'المكالمات'],
  'call.back': ['Call back', 'معاودة الاتصال'],
  // The popup that sends people to the call check (callCheck.ts askCallCheck).
  'cc.prompt.title': ['Calls may not reach you', 'قد لا تصلك المكالمات'],
  'cc.prompt.body': [
    'Not turned on: {items}.\n\nOpen Call check to fix it.',
    'غير مفعّل: {items}.\n\nافتح فحص المكالمات لإصلاحه.',
  ],
  'cc.prompt.open': ['Open call check', 'فتح فحص المكالمات'],
  'cc.prompt.later': ['Later', 'لاحقًا'],
  'notif.reply': ['Reply', 'رد'],
  'notif.message': ['Message', 'رسالة'],
  'notif.mark.read': ['Mark as read', 'تعليم كمقروءة'],
  'reply.not.sent': ['Reply not sent', 'لم يُرسَل الرد'],
  'reply.not.sent.yet': ['Reply not sent yet', 'لم يُرسَل الرد بعد'],
  'the.chat': ['the chat', 'الدردشة'],

  // ---- polls (Poll.tsx) ----
  'poll.votes': ['Poll votes', 'أصوات الاستطلاع'],
  'poll.anonymous': ['Anonymous poll', 'استطلاع مجهول'],
  'poll.admins.only': ['Only group admins can see who voted.', 'يرى مشرفو المجموعة فقط من صوّت.'],
  'poll.option.none': ['No votes', 'لا توجد أصوات'],
  'poll.voted.at': ['{day}, {time}', '{day}، {time}'],
  'poll.people': [
    en('{n} vote', '{n} votes'),
    ar({zero: 'لا أصوات', one: 'صوت واحد', two: 'صوتان', few: '{n} أصوات', many: '{n} صوتاً', other: '{n} صوت'}),
  ],
  'poll.no.votes.dot': ['No votes yet.', 'لا توجد أصوات بعد.'],
  'poll.no.votes': ['No votes yet', 'لا توجد أصوات بعد'],
  'poll.select.many': ['Select one or more', 'اختر خياراً أو أكثر'],
  'poll.select.one': ['Select one', 'اختر خياراً واحداً'],
  'poll.option.votes': [
    en('{text}, {n} vote', '{text}, {n} votes'),
    ar({zero: '{text}، لا أصوات', one: '{text}، صوت واحد', two: '{text}، صوتان', few: '{text}، {n} أصوات', many: '{text}، {n} صوتاً', other: '{text}، {n} صوت'}),
  ],
  'poll.sending': ['Sending poll…', 'جارٍ إرسال الاستطلاع…'],
  'poll.view.votes': [
    en('View votes · {n} person', 'View votes · {n} people'),
    ar({one: 'عرض الأصوات · شخص واحد', two: 'عرض الأصوات · شخصان', few: 'عرض الأصوات · {n} أشخاص', many: 'عرض الأصوات · {n} شخصاً', other: 'عرض الأصوات · {n} شخص'}),
  ],
  'poll.need.question': ['Type the poll question.', 'اكتب سؤال الاستطلاع.'],
  'poll.question.long': ['The poll question is too long.', 'سؤال الاستطلاع طويل جداً.'],
  'poll.need.options': ['A poll needs at least 2 options.', 'يحتاج الاستطلاع إلى خيارين على الأقل.'],
  'poll.option.long': ['A poll option is too long.', 'أحد خيارات الاستطلاع طويل جداً.'],
  'poll.options.same': ['Each poll option must be different.', 'يجب أن يكون كل خيار مختلفاً عن الآخر.'],
  'poll.create': ['Create poll', 'إنشاء استطلاع'],
  'poll.question': ['Question', 'السؤال'],
  'poll.ask': ['Ask a question', 'اطرح سؤالاً'],
  'poll.options': ['Options', 'الخيارات'],
  'poll.option.n': ['Option {n}', 'الخيار {n}'],
  'poll.remove.option': ['Remove option {n}', 'إزالة الخيار {n}'],
  'poll.allow.multiple': ['Allow multiple answers', 'السماح بأكثر من إجابة'],
  'poll.send': ['Send poll', 'إرسال الاستطلاع'],

  // ---- stickers (StickerTray, stickers/library.ts) ----
  'stickers.company': ['Company', 'الشركة'],
  'stickers.recent': ['Recent', 'الأخيرة'],
  'stickers.favourites': ['Favourites', 'المفضلة'],
  'stickers.mine': ['My stickers', 'ملصقاتي'],
  'stickers.pack': ['Emoji', 'الإيموجي'],
  'stickers.company.none': ['The company has not added stickers yet.', 'لم تُضف الشركة ملصقات بعد.'],
  'stickers.recent.none': ['Stickers you send show here.', 'تظهر هنا الملصقات التي ترسلها.'],
  'stickers.favourites.none': [
    'Hold a sticker and tap Add to favourites. You can also star a sticker someone sent you.',
    'اضغط مطولاً على ملصق ثم اختر إضافة إلى المفضلة. يمكنك أيضاً تمييز ملصق أرسله لك أحدهم بنجمة.',
  ],
  'stickers.mine.none': ['Tap + to make a sticker from a photo.', 'اضغط + لصنع ملصق من صورة.'],
  'sticker.unfavourite': ['Remove from favourites', 'إزالة من المفضلة'],
  'sticker.favourite': ['Add to favourites', 'إضافة إلى المفضلة'],
  'sticker.delete': ['Delete sticker', 'حذف الملصق'],
  'sticker.make.title': ['Make sticker', 'صنع ملصق'],
  'sticker.remove.bg.q': ['Remove the background?', 'إزالة الخلفية؟'],
  'sticker.remove.bg': ['Remove background', 'إزالة الخلفية'],
  'sticker.keep': ['Keep as it is', 'إبقاؤها كما هي'],
  'sticker.make.failed': ['That photo could not be made into a sticker.', 'تعذّر تحويل هذه الصورة إلى ملصق.'],
  'sticker.make.from.photo': ['Make a sticker from a photo', 'صنع ملصق من صورة'],
  'sticker.with.emoji': ['Sticker {emoji}', 'ملصق {emoji}'],
  'sticker.make': ['Make a sticker', 'صنع ملصق'],
  'sticker.max': ['You can keep up to {n} stickers. Remove some first.', 'يمكنك الاحتفاظ بما يصل إلى {n} ملصق. احذف بعضها أولاً.'],
  'sticker.save.failed': ['The sticker could not be saved.', 'تعذّر حفظ الملصق.'],
  'sticker.gone': ['This sticker is not on the phone any more.', 'لم يعد هذا الملصق موجوداً على الهاتف.'],

  // ---- the assistant's approval cards (AgentCard, approvals.ts) ----
  'agent.load.failed': ['Could not load this request.', 'تعذّر تحميل هذا الطلب.'],
  'agent.not.done': ['Not done', 'لم يتم التنفيذ'],
  'agent.try.again': ['Try again.', 'حاول مرة أخرى.'],
  'agent.reject.body': ['Nothing will be changed.', 'لن يتم تغيير أي شيء.'],
  'agent.apply.body': [
    'Approving applies this change in ERP, using your own account and permissions. Review it first.',
    'الموافقة تطبّق هذا التغيير في نظام ERP باستخدام حسابك وصلاحياتك. راجعه أولاً.',
  ],
  'agent.record.body': [
    'Approving records your decision. This kind of change is not applied automatically, so nothing will be changed in ERP.',
    'الموافقة تسجّل قرارك. هذا النوع من التغييرات لا يُطبَّق تلقائياً، لذا لن يتغير شيء في نظام ERP.',
  ],
  'agent.reject.request': ['Reject request', 'رفض الطلب'],
  'agent.approve.apply': ['Approve and apply', 'موافقة وتطبيق'],
  'agent.approve': ['Approve', 'موافقة'],
  'agent.reject': ['Reject', 'رفض'],
  'agent.apply.again': ['Apply again', 'تطبيق مرة أخرى'],
  'loading': ['Loading…', 'جارٍ التحميل…'],
  'agent.change.request': ['Change request', 'طلب تغيير'],
  'agent.waiting': ['Waiting for your approval', 'بانتظار موافقتك'],
  'agent.rejected': ['Rejected', 'مرفوض'],
  'agent.expired': ['Expired', 'منتهي الصلاحية'],
  'agent.unavailable': ['No longer available', 'لم يعد متاحاً'],
  'agent.approved.running': ['Approved · running in Messenger', 'تمت الموافقة · قيد التنفيذ في مراسلة درر'],
  'agent.approved.done': ['Approved · done', 'تمت الموافقة · تم التنفيذ'],
  'agent.not.applied': ['Not applied', 'لم يُطبَّق'],
  'agent.approved.pending': ['Approved · not applied yet', 'تمت الموافقة · لم يُطبَّق بعد'],
  'agent.approved.recorded': [
    'Approved · recorded (nothing changed in ERP)',
    'تمت الموافقة · سُجّلت (لم يتغير شيء في نظام ERP)',
  ],

  // ---- app updates (AppUpdatePrompt, appInstaller.ts) ----
  'update.downloading': ['Downloading…', 'جارٍ التنزيل…'],
  'update.progress': ['{percent}%  ·  {got} of {total} MB', '{percent}%  ·  {got} من {total} ميجابايت'],
  'update.opening': ['Opening the installer…', 'جارٍ فتح أداة التثبيت…'],
  'update.browser.busy': ['Downloading in browser…', 'جارٍ التنزيل في المتصفح…'],
  'update.again': ['Download again', 'تنزيل مرة أخرى'],
  'update.allow.source': [
    'Turn on "Allow from this source" for {app}, then come back. The update continues by itself.',
    'فعّل "السماح من هذا المصدر" لتطبيق {app}، ثم عُد. سيكمل التحديث تلقائياً.',
  ],
  'update.in.browser': [
    'The download ({n} MB) started in your browser. It can take a few minutes; watch the notification bar. When it finishes, tap the download and choose Install. No need to tap Update again.',
    'بدأ التنزيل ({n} ميجابايت) في المتصفح. قد يستغرق بضع دقائق؛ تابع شريط الإشعارات. عند انتهائه، اضغط على الملف واختر تثبيت. لا حاجة للضغط على تحديث مرة أخرى.',
  ],
  'update.installer.failed': ["Couldn't open the installer. Try again.", 'تعذّر فتح أداة التثبيت. حاول مرة أخرى.'],
  'update.title': ['Update application', 'تحديث التطبيق'],
  'update.ready': ['{name} {version} is ready', '{name} {version} جاهز'],
  'update.size': [' ({n} MB download)', ' (تنزيل {n} ميجابايت)'],
  'update.keeps': ['. Your chats and sign-in stay as they are.', '. تبقى محادثاتك وتسجيل دخولك كما هي.'],
  'update.later': ['Later', 'لاحقاً'],
  'update.now': ['Update', 'تحديث'],
  'update.download.failed': ['The update download failed ({status}).', 'فشل تنزيل التحديث ({status}).'],
  'update.damaged': ['The downloaded update is damaged. It will download again.', 'التحديث الذي تم تنزيله تالف. سيُنزَّل من جديد.'],

  // ---- Report a problem (ReportProblemScreen) ----
  'report.section': ['Something else wrong?', 'مشكلة أخرى؟'],
  'report.problem': ['Report a problem', 'الإبلاغ عن مشكلة'],
  'report.intro': [
    'Tell IT what went wrong: what you were doing, what you expected and what happened.',
    'أخبر قسم تقنية المعلومات بما حدث: ماذا كنت تفعل، وما الذي توقعته، وما الذي حدث.',
  ],
  'report.placeholder': ['Describe the problem…', 'صف المشكلة…'],
  'report.add.picture': ['Add a screenshot', 'إضافة لقطة شاشة'],
  'report.remove.picture': ['Remove the screenshot', 'إزالة لقطة الشاشة'],
  'report.picture.failed': ["The picture couldn't be opened. Try another one.", 'تعذّر فتح الصورة. جرّب صورة أخرى.'],
  'report.attached': [
    "Your phone's details are sent with it (app version and update, notification and call settings, network, recent errors), so IT can find the cause.",
    'تُرسل معها تفاصيل هاتفك (إصدار التطبيق والتحديث، وإعدادات الإشعارات والمكالمات، والشبكة، والأخطاء الأخيرة) ليتمكن قسم تقنية المعلومات من معرفة السبب.',
  ],
  'report.send': ['Send', 'إرسال'],
  'report.sent': ['Sent. IT will look into it and get back to you.', 'تم الإرسال. سيتابع قسم تقنية المعلومات الأمر ويعود إليك.'],
  'report.done': ['Done', 'تم'],
  'report.failed.offline': ["It couldn't be sent. Check your connection and try again.", 'تعذّر الإرسال. تحقق من الاتصال وحاول مرة أخرى.'],
  'report.failed.unsupported': ["Reporting isn't available yet. Tell IT directly.", 'الإبلاغ غير متاح بعد. تواصل مع قسم تقنية المعلومات مباشرة.'],
  'report.failed.busy': ['Too many reports today. Try again tomorrow.', 'بلاغات كثيرة اليوم. حاول مرة أخرى غداً.'],
  'report.failed.signed.out': ['Open Messenger first, then try again.', 'افتح المراسلة أولاً، ثم حاول مرة أخرى.'],
  'report.failed.refused': ["It couldn't be sent. Try again.", 'تعذّر الإرسال. حاول مرة أخرى.'],
  'report.failed.too.large': ['This picture is too large. Pick a smaller one.', 'هذه الصورة كبيرة جداً. اختر صورة أصغر.'],

  // ---- silent (EAS) updates (SilentUpdateNotice) ----
  'ota.title': ['New update downloaded', 'تم تنزيل تحديث جديد'],
  'ota.body': [
    'The latest update has been downloaded to your app. To see the changes, restart the app.',
    'تم تنزيل آخر تحديث إلى تطبيقك. لرؤية التغييرات، أعد تشغيل التطبيق.',
  ],
  'ota.steps': [
    "1. Close the app.\n2. Remove it from recent apps (swipe it away).\n3. Open the app again. If you don't see the changes, repeat once or twice.",
    '١. أغلق التطبيق.\n٢. أزله من التطبيقات الأخيرة (اسحبه بعيداً).\n٣. افتح التطبيق مرة أخرى. إذا لم تظهر التغييرات، كرر ذلك مرة أو مرتين.',
  ],
  'ota.ok': ['OK', 'حسناً'],
  'ota.restart': ['Restart now', 'إعادة التشغيل الآن'],
  'ota.number': ['Update {n}', 'التحديث {n}'],
  'ota.number.from': ['Update {n} (you have update {current})', 'التحديث {n} (لديك التحديث {current})'],

  // ---- files (downloads.ts, upload.ts, whatsapp.ts, api.ts) ----
  'file.not.ready': ['This file is not ready yet.', 'هذا الملف غير جاهز بعد.'],
  'download.failed': ['The file could not be downloaded. Try again.', 'تعذّر تنزيل الملف. حاول مرة أخرى.'],
  'download.description': ['Downloaded from Messenger', 'تم التنزيل من مراسلة درر'],
  'download.saved': ['Saved to Downloads', 'تم الحفظ في التنزيلات'],
  'download.already': ['Already in Downloads', 'موجود في التنزيلات'],
  'download.again': ['Download again', 'تنزيل مرة أخرى'],
  'download.busy': ['Downloading…', 'جارٍ التنزيل…'],
  'download.no.app': ['No app on this phone can open this file. It is in Downloads.', 'لا يوجد تطبيق على هذا الهاتف يمكنه فتح هذا الملف. إنه في التنزيلات.'],
  'upload.failed': ['Upload failed.', 'فشل الرفع.'],
  'upload.cancelled': ['Upload cancelled.', 'تم إلغاء الرفع.'],
  'upload.network': ['Upload failed. Check your network.', 'فشل الرفع. تحقق من اتصالك بالشبكة.'],
  'upload.empty': ['The file is empty.', 'الملف فارغ.'],
  'upload.unreadable': ['The file could not be read.', 'تعذّرت قراءة الملف.'],
  'upload.slow': ['The server is slow to finish. Trying again.', 'الخادم بطيء في الإنهاء. جارٍ إعادة المحاولة.'],
  'wa.update.needed': [
    'To forward files to WhatsApp, install the latest app update. Text can be forwarded already.',
    'لإعادة توجيه الملفات إلى واتساب، ثبّت آخر تحديث للتطبيق. يمكن إعادة توجيه النصوص الآن.',
  ],
  'wa.not.installed': ['WhatsApp is not installed on this phone.', 'واتساب غير مثبّت على هذا الهاتف.'],
  'wa.fetch.failed': ["Couldn't get the file. Check your connection and try again.", 'تعذّر جلب الملف. تحقق من الاتصال وحاول مرة أخرى.'],
  'wa.link.expired': ['This link has expired. Go back and open the chat again.', 'انتهت صلاحية هذا الرابط. ارجع وافتح الدردشة مجدداً.'],
  'wa.fetch.retry': ["Couldn't get the file. Try again.", 'تعذّر جلب الملف. حاول مرة أخرى.'],
  'cutout.offline': ['The background could not be removed. Check your connection.', 'تعذّرت إزالة الخلفية. تحقق من الاتصال.'],
  'cutout.failed': ['The background could not be removed.', 'تعذّرت إزالة الخلفية.'],
  'message.too.long': ['Messages can be up to {max} characters.', 'يمكن أن تصل الرسالة إلى {max} حرف كحد أقصى.'],
  'message.no.file': ['This message has no file.', 'لا تحتوي هذه الرسالة على ملف.'],
  'voice.in.call': ["You can't play voice messages during a call.", 'لا يمكن تشغيل الرسائل الصوتية أثناء المكالمة.'],

  // ---- sharing into Messenger from other apps (ShareBridge, share/inbox.ts) ----
  'share.send.to': ['Send to…', 'إرسال إلى…'],
  'share.search': ['Search chats', 'البحث في الدردشات'],
  'share.no.chats': ['No chats found.', 'لم يُعثر على دردشات.'],
  'share.photos': [
    en('{n} photo', '{n} photos'),
    ar({one: 'صورة واحدة', two: 'صورتان', few: '{n} صور', many: '{n} صورة', other: '{n} صورة'}),
  ],
  'share.videos': [
    en('{n} video', '{n} videos'),
    ar({one: 'فيديو واحد', two: 'فيديوهان', few: '{n} فيديوهات', many: '{n} فيديو', other: '{n} فيديو'}),
  ],
  'share.files': [
    en('{n} file', '{n} files'),
    ar({one: 'ملف واحد', two: 'ملفان', few: '{n} ملفات', many: '{n} ملفاً', other: '{n} ملف'}),
  ],
  'share.and.message': [' and a message', ' ورسالة'],

  // ---- reactions, locations and pictures in a chat (ReactionsSheet, LocationCard, ChatImage) ----
  'reactions.count': [
    en('{n} reaction', '{n} reactions'),
    ar({one: 'تفاعل واحد', two: 'تفاعلان', few: '{n} تفاعلات', many: '{n} تفاعلاً', other: '{n} تفاعل'}),
  ],
  'reactions.all': ['All {n}', 'الكل {n}'],
  'reaction.remove.mine': ['Remove my reaction', 'إزالة تفاعلي'],
  'reaction.tap.remove': ['Tap to remove', 'اضغط للإزالة'],
  'loc.card.label': ['Location. Open in Maps', 'الموقع. افتح في الخرائط'],
  'loc.card.label.address': ['Location: {address}. Open in Maps', 'الموقع: {address}. افتح في الخرائط'],
  'loc.open.maps': ['Open in Maps', 'فتح في الخرائط'],
  'image.tap.retry': ['Tap to retry', 'اضغط لإعادة المحاولة'],

  // ---- emoji and chat search (EmojiPicker, ChatSearchBar, search.ts) ----
  'emoji.people': ['Smileys & people', 'الوجوه والأشخاص'],
  'emoji.nature': ['Animals & nature', 'الحيوانات والطبيعة'],
  'emoji.food': ['Food & drink', 'الطعام والشراب'],
  'emoji.activities': ['Activities', 'الأنشطة'],
  'emoji.travel': ['Travel & places', 'السفر والأماكن'],
  'emoji.objects': ['Objects', 'الأشياء'],
  'emoji.symbols': ['Symbols', 'الرموز'],
  'emoji.flags': ['Flags', 'الأعلام'],
  'emoji.recent': ['Recently used', 'المستخدمة مؤخراً'],
  'emoji.choose.reaction': ['Choose a reaction', 'اختر تفاعلاً'],
  'emoji.search': ['Search emoji', 'البحث عن إيموجي'],
  'emoji.none': ['No emoji found', 'لم يُعثر على إيموجي'],
  'search.close': ['Close search', 'إغلاق البحث'],
  'search.older': ['Older match', 'النتيجة الأقدم'],
  'search.newer': ['Newer match', 'النتيجة الأحدث'],
  'search.date': ['Go to a date', 'الانتقال إلى تاريخ'],
  'search.date.go': ['Go to date', 'انتقال'],
  'search.date.none': ['No messages on or after {date}.', 'لا توجد رسائل في {date} أو بعده.'],
  'search.date.next': ['No messages on {date}. Showing {next}.', 'لا توجد رسائل في {date}. تُعرض رسائل {next}.'],
  'search.date.failed': [
    "Couldn't open that date. Check your connection and try again.",
    'تعذر فتح هذا التاريخ. تحقق من الاتصال وحاول مرة أخرى.',
  ],
  'search.no.results': ['No results', 'لا توجد نتائج'],

  // ---- the photo and file viewer (MediaViewer) ----
  'viewer.download': ['Download', 'تنزيل'],
  'viewer.print': ['Print', 'طباعة'],
  'viewer.share.update': ['Update the app to share files from here.', 'حدّث التطبيق لمشاركة الملفات من هنا.'],
  'viewer.share': ['Share', 'مشاركة'],
  'viewer.go.to': ['Go to message', 'الانتقال إلى الرسالة'],

  // ---- sending photos (PhotoReview, its editor, files.ts) ----
  'photo.cannot.edit': ['This photo cannot be edited.', 'لا يمكن تعديل هذه الصورة.'],
  'photo.crop.pen': ['Crop / Rotate / Pen', 'قص / تدوير / قلم'],
  'photo.remove.one': ['Remove this one', 'إزالة هذا العنصر'],
  'photo.add.caption': ['Add a caption', 'أضف تعليقاً'],
  'photo.caption.for': ['Caption for item {n}', 'تعليق العنصر {n}'],
  'photo.caption': ['Caption', 'التعليق'],
  'photo.item': ['Item {n}', 'العنصر {n}'],
  'photo.item.captioned': ['Item {n}, has a caption', 'العنصر {n}، له تعليق'],
  'photo.edited.save.failed': ['The edited photo could not be saved.', 'تعذّر حفظ الصورة المعدّلة.'],
  'editor.opening': ['Opening the photo…', 'جارٍ فتح الصورة…'],
  'editor.crop': ['Crop', 'قص'],
  'editor.rotate': ['Rotate', 'تدوير'],
  'editor.pen': ['Pen', 'قلم'],
  'editor.undo': ['Undo', 'تراجع'],
  'editor.whole': ['Whole photo', 'الصورة كاملة'],
  'editor.apply.crop': ['Apply crop', 'تطبيق القص'],
  'editor.pen.colour': ['Pen colour', 'لون القلم'],

  // ---- reports (ReportModal, blocks.ts) ----
  'report.title': ['Report', 'إبلاغ'],
  'report.failed': ["The report couldn't be sent. Try again.", 'تعذّر إرسال البلاغ. حاول مرة أخرى.'],
  'report.thanks': ['Thanks for reporting', 'شكراً على الإبلاغ'],
  'report.thanks.body': [
    'HR reviews every report within 24 hours and takes action, which can include removing the content and the person’s access.',
    'تراجع الموارد البشرية كل بلاغ خلال 24 ساعة وتتخذ الإجراء المناسب، وقد يشمل ذلك إزالة المحتوى وإيقاف وصول الشخص.',
  ],
  'report.block.name': ['Block {name}', 'حظر {name}'],
  'report.block': ['Block', 'حظر'],
  'report.message': ['Report message', 'الإبلاغ عن رسالة'],
  'report.message.note': [
    "The message from {name} is sent to HR with your report. {name} isn't told who reported it.",
    'تُرسَل رسالة {name} إلى الموارد البشرية مع بلاغك. لن يُعرف {name} من أبلغ عنها.',
  ],
  'report.person.note': [
    "HR reviews your report. {name} isn't told who reported them.",
    'تراجع الموارد البشرية بلاغك. لن يُعرف {name} من أبلغ عنه.',
  ],
  'report.details': ['Add details (optional)', 'أضف تفاصيل (اختياري)'],
  'report.reason.spam': ['Spam', 'رسائل مزعجة'],
  'report.reason.harassment': ['Harassment or bullying', 'تحرش أو تنمّر'],
  'report.reason.hate': ['Hate speech', 'خطاب كراهية'],
  'report.reason.threats': ['Threats or violence', 'تهديد أو عنف'],
  'report.reason.sexual': ['Sexual or inappropriate content', 'محتوى جنسي أو غير لائق'],
  'report.reason.other': ['Something else', 'سبب آخر'],
  'sign.in.to.messenger': ['Sign in to Messenger.', 'سجّل الدخول إلى مراسلة درر.'],

  // ---- sharing a location (LocationSheet, LocationCard, location.ts) ----
  'loc.not.found': ['Your location could not be found.', 'تعذّر تحديد موقعك.'],
  'loc.share': ['Share location', 'مشاركة الموقع'],
  'loc.no.address': ['No address found for this spot', 'لم يُعثر على عنوان لهذا المكان'],
  'loc.finding': ['Finding your location…', 'جارٍ تحديد موقعك…'],
  'loc.send.current': ['Send your current location', 'إرسال موقعك الحالي'],
  'loc.refresh.label': ['Refresh location', 'تحديث الموقع'],
  'loc.refresh': ['Refresh', 'تحديث'],
  'loc.accurate.km': ['Accurate to {n} km', 'بدقة {n} كم'],
  'loc.accurate.m': ['Accurate to {n} m', 'بدقة {n} م'],
  'loc.shared': ['Shared location', 'موقع تمت مشاركته'],
  'loc.no.maps': ['No maps app could open this location.', 'لا يوجد تطبيق خرائط يمكنه فتح هذا الموقع.'],
  'loc.permission.failed': ['Unable to request location permission. Please try again.', 'تعذّر طلب إذن الموقع. يرجى المحاولة مرة أخرى.'],
  'loc.permission.denied': [
    'Location permission denied. Allow {app} to use your location in Settings to share where you are.',
    'تم رفض إذن الموقع. اسمح لـ {app} باستخدام موقعك من الإعدادات لمشاركة مكانك.',
  ],
  'loc.not.found.window': [
    'Your location could not be found. Try again, ideally near a window or outdoors.',
    'تعذّر تحديد موقعك. حاول مرة أخرى، ويفضّل قرب نافذة أو في الخارج.',
  ],
  'loc.services.off': ['Location services are off. Turn them on to share your location.', 'خدمات الموقع متوقفة. فعّلها لمشاركة موقعك.'],
  'loc.not.found.again': ['Your location could not be found. Try again.', 'تعذّر تحديد موقعك. حاول مرة أخرى.'],
  'reply.to.reason': ['To {chat}: {reason}', 'إلى {chat}: {reason}'],
  'reply.could.not': ['it could not be sent', 'تعذّر إرساله'],
  'reply.could.not.dot': ['it could not be sent.', 'تعذّر إرساله.'],
  'reply.signed.out': ['Messenger is signed out. Sign in and send it again.', 'تم تسجيل الخروج من مراسلة درر. سجّل الدخول وأرسله مجدداً.'],
  'reply.someone.else': ['Messenger is now signed in as someone else.', 'مراسلة درر مسجّلة الآن باسم شخص آخر.'],
  'reply.too.long': ['it waited too long to send.', 'انتظر طويلاً قبل الإرسال.'],
  'reply.no.connection': [
    'To {chat}: no connection. It will be sent when you open {app}.',
    'إلى {chat}: لا يوجد اتصال. سيُرسَل عند فتح {app}.',
  ],
  'reply.open.to.send': ['To {chat}. Open {app} to send it.', 'إلى {chat}. افتح {app} لإرساله.'],
  // ---- calls: permissions, outputs, ended screen ----
  'call.mic.title': ['Microphone', 'الميكروفون'],
  'call.open.settings': ['Open Settings', 'فتح الإعدادات'],
  'call.camera.denied': [
    "Camera access is off, so this is a voice call. Allow the camera in Settings to be seen.",
    'الوصول إلى الكاميرا متوقف، لذا هذه مكالمة صوتية. اسمح بالكاميرا من الإعدادات ليراك الآخرون.',
  ],
  'call.again': ['Call again', 'اتصل مجدداً'],
  'call.output.title': ['Audio output', 'إخراج الصوت'],
  'call.output.speaker': ['Speaker', 'مكبّر الصوت'],
  'call.output.phone': ['Phone', 'الهاتف'],
  'call.output.headset': ['Headset', 'سماعة الرأس'],
  'call.output.bluetooth': ['Bluetooth', 'بلوتوث'],
  // ---- notifications off ----
  'notif.off': [
    "Notifications are off: messages and calls won't reach you while Messenger is closed.",
    'الإشعارات متوقفة: لن تصلك الرسائل والمكالمات وتطبيق المراسلة مغلق.',
  ],
  'notif.turn.on': ['Turn on', 'تشغيل'],
  // ---- time limits ----
  'edit.too.old': [
    'Messages can be edited for {n} minutes after sending. Send a new message instead.',
    'يمكن تعديل الرسائل خلال {n} دقيقة من إرسالها. أرسل رسالة جديدة بدلاً من ذلك.',
  ],
  'delete.everyone.too.old': [
    'Messages can be deleted for everyone only within {n} hours of sending.',
    'يمكن حذف الرسائل لدى الجميع خلال {n} ساعة فقط من إرسالها.',
  ],
  'new.messages.below': [
    en('1 new message', '{n} new messages'),
    ar({
      one: 'رسالة جديدة',
      two: 'رسالتان جديدتان',
      few: '{n} رسائل جديدة',
      many: '{n} رسالة جديدة',
      other: '{n} رسالة جديدة',
    }),
  ],
  // ---- staff status pill (chat-list top bar) ----
  'st.a.lunch_out': ['Lunch out', 'خروج للغداء'],
  'st.a.lunch_in': ['Lunch in', 'عودة من الغداء'],
  'st.a.break_out': ['Break out', 'بدء الاستراحة'],
  'st.a.break_in': ['Break in', 'نهاية الاستراحة'],
  'st.a.prayer_out': ['Prayer out', 'خروج للصلاة'],
  'st.a.prayer_in': ['Prayer in', 'عودة من الصلاة'],
  'st.a.market_out': ['Market out', 'الخروج إلى السوق'],
  'st.a.collection_out': ['Collection out', 'الخروج للتحصيل'],
  'st.a.office_in': ['Office in', 'العودة إلى المكتب'],
  'st.in.office': ['In office', 'في المكتب'],
  'st.lunch': ['At lunch', 'في الغداء'],
  'st.break': ['On break', 'في استراحة'],
  'st.prayer': ['At prayer', 'في الصلاة'],
  'st.market': ['In market', 'في السوق'],
  'st.collection': ['On collection', 'في التحصيل'],
  'st.since': ['{state} since {time}', '{state} منذ {time}'],
  'st.from.work': ['{state} since {time}', '{state} منذ {time}'],
  'st.pill.a11y': ['Your status: {state}. Tap to change.', 'حالتك: {state}. اضغط للتغيير.'],
  'st.step.out': ['Step out for…', 'الخروج من أجل…'],
  'st.step.out.sub': ['One tap. The time and your location are saved.', 'بضغطة واحدة يُحفظ الوقت وموقعك.'],
  'st.market.sub': ['Visiting customers · goes to your manager', 'زيارة العملاء · تصل إلى مديرك'],
  'st.market.sub.name': ['Visiting customers · goes to {name}', 'زيارة العملاء · تصل إلى {name}'],
  'st.collection.sub': ['Collecting payments · goes to the collection team leader', 'تحصيل المدفوعات · تصل إلى قائد فريق التحصيل'],
  'st.out.since': ['Out since {time}.', 'خارج منذ {time}.'],
  'st.from.market.note': ['Or step out for:', 'أو اخرج من أجل:'],
  'st.only.back': ['Only this button works until you are back.', 'يعمل هذا الزر فقط حتى تعود.'],
  'st.tapped': ['{action} · {time}', '{action} · {time}'],
  'st.location.saved': ['location saved', 'تم حفظ الموقع'],
  'st.no.location': ['no location', 'بدون موقع'],
  'st.undo': ['UNDO', 'تراجع'],
  'st.undo.title': ['Undo', 'تراجع'],
  'st.loc.title': ['Location', 'الموقع'],
  'st.loc.save.without': ['Save without location', 'حفظ بدون موقع'],
  'st.loc.failed': ["Your location couldn't be found.", 'تعذّر تحديد موقعك.'],
  // ---- automatic status (zones between check-in and check-out) ----
  'sa.btn.not.right': ['Not right', 'غير صحيح'],
  'sa.btn.ok': ['OK', 'حسنًا'],
  'sa.btn.lunch.no': ["No, I'm working", 'لا، أنا أعمل'],
  'sa.btn.lunch.yes': ['Yes, at lunch', 'نعم، في الغداء'],
  'sa.btn.errand': ['Work errand', 'مهمة عمل'],
  'sa.btn.break.yes': ['Yes, a break', 'نعم، استراحة'],
  'sa.channel': ['Status', 'الحالة'],
  'sa.auto': ['automatic', 'تلقائي'],
  'sa.auto.a11y': ['set automatically', 'تم تعيينها تلقائيًا'],
  'sa.since.auto': ['{state} since {time} · automatic', '{state} منذ {time} · تلقائي'],
  'sa.back.office': ['Office in happens by itself when you reach any office', 'تُسجَّل العودة إلى المكتب تلقائيًا عند وصولك إلى أي مكتب'],
  'sa.back.break': ['Break in happens by itself when you are back', 'تُسجَّل نهاية الاستراحة تلقائيًا عند عودتك'],
  'sa.back.lunch': ['Lunch in happens by itself when you leave home', 'تُسجَّل العودة من الغداء تلقائيًا عند مغادرتك المنزل'],
  'sa.card.lunch.title': ['Are you at lunch?', 'هل أنت في الغداء؟'],
  'sa.card.lunch.body': [
    "You reached home at {time}. It's lunch time, so Lunch out was marked. No answer keeps it.",
    'وصلت إلى المنزل الساعة {time}. إنه وقت الغداء، لذا سُجّل الخروج للغداء. إن لم تُجب يبقى كما هو.',
  ],
  'sa.card.break.body': [
    'You left the office. Out for work, like the bank or a ministry? Tap Work errand.',
    'غادرت المكتب. هل خرجت لعمل، مثل البنك أو وزارة؟ اضغط مهمة عمل.',
  ],
  'sa.card.left.office': ['You left the office.', 'غادرت المكتب.'],
  'sa.card.reached.office': ["You're back at the office.", 'عدت إلى المكتب.'],
  'sa.card.left.home': ['You left home.', 'غادرت المنزل.'],
  'sa.card.a11y': ['Automatic status change', 'تغيير تلقائي للحالة'],
  'sa.or.step.out': ['Or step out:', 'أو اخرج من أجل:'],
  'sa.row.title': ['Automatic status', 'الحالة التلقائية'],
  'sa.row.on': ['On · working now', 'مفعّلة · تعمل الآن'],
  'sa.row.waiting': ['On · starts at your check-in', 'مفعّلة · تبدأ عند تسجيل حضورك'],
  'sa.row.off': ['Off · tap to turn on', 'متوقفة · اضغط للتفعيل'],
  'sa.row.perm': ['Needs location permission · tap to fix', 'تحتاج إذن الموقع · اضغط للإصلاح'],
  'sa.off.title': ['Turn off automatic status?', 'إيقاف الحالة التلقائية؟'],
  'sa.off.body': [
    'You will tap Market out, Break and Lunch yourself again. You can turn it back on here.',
    'ستضغط بنفسك مرة أخرى على الخروج إلى السوق والاستراحة والغداء. يمكنك إعادة تفعيلها من هنا.',
  ],
  'sa.off.btn': ['Turn off', 'إيقاف'],
  'sa.queue.title': [
    ({n}) => (Number(n) === 1 ? '1 change saved on this phone' : `${n} changes saved on this phone`),
    ({n}) => (Number(n) === 1 ? 'تغيير واحد محفوظ على هذا الهاتف' : `${n} تغييرات محفوظة على هذا الهاتف`),
  ],
  'sa.queue.sub': [
    'They go to ERP and the groups with their real times as soon as you are online',
    'تُرسَل إلى ERP والمجموعات بأوقاتها الفعلية فور اتصالك بالإنترنت',
  ],
  'sa.c.title': ['Your status, set for you', 'حالتك، تُسجَّل عنك'],
  'sa.c.intro': [
    'Durar marks Market out, Break out and Lunch for you when you leave the office or reach home. No more forgetting to tap.',
    'يسجّل Durar الخروج إلى السوق والاستراحة والغداء عنك عندما تغادر المكتب أو تصل إلى المنزل. لن تنسى الضغط بعد اليوم.',
  ],
  'sa.c.hours.title': ['Only in working hours', 'خلال ساعات العمل فقط'],
  'sa.c.hours.body': [
    'From your morning check-in to your check-out. Nothing after that, nothing on days off.',
    'من تسجيل حضورك صباحًا حتى تسجيل انصرافك. لا شيء بعد ذلك، ولا شيء في أيام الإجازة.',
  ],
  'sa.c.zones.title': ['Only office and home zones', 'مناطق المكتب والمنزل فقط'],
  'sa.c.zones.body': [
    "The phone notices when you cross a zone's edge. Your route is not recorded.",
    'يلاحظ الهاتف عبورك حدود المنطقة فقط. لا يُسجَّل مسارك.',
  ],
  'sa.c.people.title': ['Same people as your taps', 'نفس الأشخاص كما في ضغطاتك'],
  'sa.c.people.body': [
    "Your manager's activity group and the movement log in ERP see status changes, not a map. You can always correct a wrong one.",
    'مجموعة نشاط مديرك وسجل الحركة في ERP يرون تغييرات الحالة فقط، لا الخريطة. ويمكنك دائمًا تصحيح أي خطأ.',
  ],
  'sa.c.next': ['Next, your phone will ask', 'بعد ذلك سيسألك هاتفك'],
  'sa.c.allow.android': ['Allow all the time', 'السماح طوال الوقت'],
  'sa.c.allow.ios': ['Always', 'دائمًا'],
  'sa.c.allow.why.android': ['Needed so it works while Durar is closed.', 'مطلوب ليعمل والتطبيق مغلق.'],
  'sa.c.allow.why.ios': ['Needed so it works while Durar is closed.', 'مطلوب ليعمل والتطبيق مغلق.'],
  'sa.c.agree': [
    'I have read the location policy and agree to automatic status during working hours.',
    'قرأت سياسة الموقع وأوافق على الحالة التلقائية خلال ساعات العمل.',
  ],
  'sa.c.accept': ['Accept and continue', 'موافقة ومتابعة'],
  'sa.c.not.now': ['Not now · keep tapping myself', 'ليس الآن · سأضغط بنفسي'],
  'sa.c.perm.title': ['One more step', 'خطوة أخيرة'],
  'sa.c.perm.android': [
    'Open Settings, tap Permissions › Location and pick "Allow all the time". Then come back here.',
    'افتح الإعدادات، ثم الأذونات › الموقع واختر "السماح طوال الوقت". ثم عد إلى هنا.',
  ],
  'sa.c.perm.ios': [
    'Open Settings, tap Location and pick "Always". Then come back here.',
    'افتح الإعدادات، ثم الموقع واختر "دائمًا". ثم عد إلى هنا.',
  ],
  'sa.c.perm.denied': [
    'Durar has no location permission. Turn it on in Settings first.',
    'لا يملك Durar إذن الموقع. فعّله من الإعدادات أولًا.',
  ],
  'sa.c.open.settings': ['Open settings', 'فتح الإعدادات'],
  'sa.c.check.again': ["I've done it", 'تم'],
  'sa.c.still.missing': [
    'Still not "all the time". Pick it in Settings, then tap again.',
    'الإذن ليس "طوال الوقت" بعد. اختره من الإعدادات ثم اضغط مرة أخرى.',
  ],
  'sa.c.failed': ["Automatic status couldn't be turned on.", 'تعذّر تفعيل الحالة التلقائية.'],
  // ---- waiting for me (approval cards: screens/PendingScreen.tsx, components/PendingList.tsx) ----
  'waiting.title': ['Waiting for me', 'بانتظاري'],
  'waiting.button': ['Waiting for me: {n}', 'بانتظاري: {n}'],
  'waiting.hint': ['Oldest first. Tap one to open it in its chat.', 'الأقدم أولاً. اضغط على أي منها لفتحه في محادثته.'],
  'waiting.empty': ['Nothing is waiting for you.', 'لا شيء بانتظارك.'],
  'waiting.error': ["Couldn't load the list. Pull down to try again.", 'تعذّر تحميل القائمة. اسحب للأسفل للمحاولة مجددًا.'],
  'waiting.reminder': ['Still waiting for you', 'ما زال بانتظارك'],
  'waiting.see.all': ['See everything waiting for me', 'عرض كل ما بانتظاري'],
  'waiting.ticket': ['Air ticket', 'تذكرة طيران'],
  'waiting.options': ['{n} options', '{n} خيارات'],
  // ---- language ----
  'language.title': ['Language', 'اللغة'],
  'language.phone': ["Phone's language", 'لغة الهاتف'],
  'language.en': ['English', 'English'],
  'language.ar': ['العربية', 'العربية'],
  'language.restart': [
    'Messenger reopens in the chosen language.',
    'ستُعاد فتح المراسلة باللغة المختارة.',
  ],
  // ---- Settings (SettingsScreen) ----
  'settings.title': ['Settings', 'الإعدادات'],
  'settings.notifications': ['Notifications', 'الإشعارات'],
  'settings.notif.system': ['Notification settings', 'إعدادات الإشعارات'],
  'settings.notif.system.sub': [
    "Sounds, banners and the lock screen, in the phone's settings",
    'الأصوات والتنبيهات وشاشة القفل، في إعدادات الهاتف',
  ],
  'settings.background': ['Background settings', 'إعدادات الخلفية'],
  'settings.background.sub': ['So messages and calls arrive on time', 'لتصل الرسائل والمكالمات في وقتها'],
  'settings.text.size': ['Text size', 'حجم الخط'],
  'settings.text.small': ['Small', 'صغير'],
  'settings.text.normal': ['Normal', 'عادي'],
  'settings.text.large': ['Large', 'كبير'],
  'settings.text.preview': [
    'Messages and what you type show at this size.',
    'تظهر الرسائل وما تكتبه بهذا الحجم.',
  ],
  'settings.storage': ['Storage', 'التخزين'],
  'settings.storage.chats': ['Chats saved on this phone', 'الدردشات المحفوظة على هذا الهاتف'],
  'settings.storage.chats.sub': [
    en('{n} chat, so it opens without waiting', '{n} chats, so they open without waiting'),
    ar({
      zero: 'لا توجد دردشات محفوظة بعد',
      one: 'دردشة واحدة، لتُفتح دون انتظار',
      two: 'دردشتان، لتُفتحا دون انتظار',
      few: '{n} دردشات، لتُفتح دون انتظار',
      many: '{n} دردشة، لتُفتح دون انتظار',
      other: '{n} دردشة، لتُفتح دون انتظار',
    }),
  ],
  'settings.storage.media': ['Photos, videos and files', 'الصور والفيديو والملفات'],
  'settings.storage.media.sub': ['Kept so they open faster', 'محفوظة لتُفتح أسرع'],
  'settings.storage.waiting': ['Files waiting to send', 'ملفات بانتظار الإرسال'],
  'settings.storage.stickers': ['My stickers', 'ملصقاتي'],
  'settings.storage.counting': ['Counting…', 'جارٍ الحساب…'],
  'settings.storage.note': [
    'The phone clears old photos and files by itself when it runs low on space, and the oldest saved messages make room for new ones.',
    'يحذف الهاتف الصور والملفات القديمة تلقائيًا عند نقص المساحة، وتُفسح أقدم الرسائل المحفوظة المجال للجديدة.',
  ],
  'settings.account': ['Account', 'الحساب'],
  'settings.about': ['About', 'حول التطبيق'],
  'settings.version': ['App version', 'إصدار التطبيق'],
  'settings.update.number': ['Update number', 'رقم التحديث'],
  'settings.update.id': ['Update id', 'معرّف التحديث'],
  'settings.update.builtin': ['Built in (no update yet)', 'مدمج (لا يوجد تحديث بعد)'],
  'settings.runtime': ['Runtime version', 'إصدار بيئة التشغيل'],
  'settings.copy.about': ['Copy these details', 'نسخ هذه التفاصيل'],
  'settings.copied': ['Copied.', 'تم النسخ.'],
  'settings.help': ['Help', 'المساعدة'],
  'settings.call.check.sub': [
    'What on this phone can stop calls ringing',
    'ما قد يمنع رنين المكالمات على هذا الهاتف',
  ],
  'settings.report': ['Report a problem', 'الإبلاغ عن مشكلة'],
  'settings.report.sub': ['Tell IT what went wrong', 'أخبر قسم تقنية المعلومات بالمشكلة'],
  // The chat list while it loads for the first time on this phone (nothing saved yet).
  'chats.loading': ['Loading your chats…', 'جارٍ تحميل دردشاتك…'],
  // ---- background settings guide (BatteryGuideScreen, batteryGuide.ts) ----
  'bg.title': ['Background settings', 'إعدادات الخلفية'],
  'bg.intro': [
    '{brand} phones stop apps in the background to save battery. Then messages and calls reach you late, or only when you open {app}. These steps keep {app} running:',
    'تُوقف هواتف {brand} التطبيقات في الخلفية لتوفير البطارية، فتصلك الرسائل والمكالمات متأخرة أو فقط عند فتح {app}. هذه الخطوات تُبقي {app} يعمل:',
  ],
  'bg.intro.other': [
    'Android can stop apps in the background to save battery. If messages or calls reach you late, let {app} run in the background:',
    'قد يوقف أندرويد التطبيقات في الخلفية لتوفير البطارية. إذا وصلتك الرسائل أو المكالمات متأخرة، اسمح لـ {app} بالعمل في الخلفية:',
  ],
  'bg.generic.1': [
    "Tap Open settings below, then Battery (or App battery usage), and pick Unrestricted (or Don't optimise).",
    'اضغط فتح الإعدادات بالأسفل، ثم البطارية (أو استخدام البطارية)، واختر غير مقيّد (أو عدم التحسين).',
  ],
  'bg.xiaomi.1': ['Tap Open settings below and turn on Autostart.', 'اضغط فتح الإعدادات بالأسفل وفعّل التشغيل التلقائي.'],
  'bg.xiaomi.2': [
    'On the same page tap Battery saver (or Battery) and pick No restrictions.',
    'في الصفحة نفسها اضغط توفير البطارية (أو البطارية) واختر بلا قيود.',
  ],
  'bg.samsung.1': [
    'Tap Open settings below, then Battery, and pick Unrestricted.',
    'اضغط فتح الإعدادات بالأسفل، ثم البطارية، واختر غير مقيّد.',
  ],
  'bg.samsung.2': [
    "In the phone's Settings › Battery › Background usage limits, make sure {app} is not under Sleeping apps or Deep sleeping apps.",
    'في إعدادات الهاتف › البطارية › حدود الاستخدام في الخلفية، تأكد أن {app} ليس ضمن التطبيقات في وضع السكون أو وضع السكون العميق.',
  ],
  'bg.samsung.3': [
    'On the same page add {app} to Never sleeping apps.',
    'في الصفحة نفسها أضف {app} إلى التطبيقات التي لا تدخل وضع السكون أبدًا.',
  ],
  'bg.oppo.1': [
    'Tap Open settings below, then Battery usage (or Battery), and turn on Allow background activity.',
    'اضغط فتح الإعدادات بالأسفل، ثم استخدام البطارية (أو البطارية)، وفعّل السماح بالنشاط في الخلفية.',
  ],
  'bg.oppo.2': [
    'On the same page turn on Allow auto launch too, if you see it.',
    'في الصفحة نفسها فعّل السماح بالتشغيل التلقائي أيضًا إن وجد.',
  ],
  'bg.oneplus.1': [
    "Tap Open settings below, then Battery usage, and turn on Allow background activity. On older phones: Battery optimisation › {app} › Don't optimise.",
    'اضغط فتح الإعدادات بالأسفل، ثم استخدام البطارية، وفعّل السماح بالنشاط في الخلفية. في الهواتف الأقدم: تحسين البطارية › {app} › عدم التحسين.',
  ],
  'bg.vivo.1': [
    'Tap Open settings below, then Battery, and allow High background power consumption.',
    'اضغط فتح الإعدادات بالأسفل، ثم البطارية، واسمح باستهلاك طاقة عالٍ في الخلفية.',
  ],
  'bg.vivo.2': [
    "Turn on Autostart for {app}: the phone's Settings › Apps › Autostart (on some phones inside i Manager).",
    'فعّل التشغيل التلقائي لـ {app}: إعدادات الهاتف › التطبيقات › التشغيل التلقائي (في بعض الهواتف داخل i Manager).',
  ],
  'bg.huawei.1': [
    "In the phone's Settings › Battery › App launch, find {app} and turn off Manage automatically.",
    'في إعدادات الهاتف › البطارية › تشغيل التطبيقات، ابحث عن {app} وأوقف الإدارة التلقائية.',
  ],
  'bg.huawei.2': [
    'In the window that opens, turn on Auto-launch, Secondary launch and Run in background.',
    'في النافذة التي تظهر فعّل التشغيل التلقائي والتشغيل الثانوي والتشغيل في الخلفية.',
  ],
  'bg.lock.hold': [
    "Open your recent apps, hold {app}'s card and tap the lock, so clearing recent apps doesn't close it.",
    'افتح التطبيقات الأخيرة، واضغط مطولًا على بطاقة {app} ثم على القفل، حتى لا يُغلق عند مسح التطبيقات الأخيرة.',
  ],
  'bg.lock.menu': [
    "Open your recent apps, tap the menu on {app}'s card (or hold it) and choose Lock.",
    'افتح التطبيقات الأخيرة، واضغط القائمة على بطاقة {app} (أو اضغط عليها مطولًا) واختر قفل.',
  ],
  'bg.lock.pull': [
    "Open your recent apps and pull {app}'s card down to lock it.",
    'افتح التطبيقات الأخيرة واسحب بطاقة {app} للأسفل لقفلها.',
  ],
  'bg.allow.background': ['Allow running in the background', 'السماح بالعمل في الخلفية'],
  'bg.done': ["I've done these steps", 'أنهيت هذه الخطوات'],
  'bg.done.note': [
    'Done. You can come back to these steps any time from Settings.',
    'تم. يمكنك العودة إلى هذه الخطوات في أي وقت من الإعدادات.',
  ],
  'bg.check.title': ['{brand} background settings', 'إعدادات الخلفية في {brand}'],
  'bg.check.todo': [
    '{brand} phones can stop the app in the background, so messages and calls arrive late. Follow the steps.',
    'قد توقف هواتف {brand} التطبيق في الخلفية فتتأخر الرسائل والمكالمات. اتبع الخطوات.',
  ],
  'bg.check.done': ['You followed the steps.', 'اتبعت الخطوات.'],
  'bg.show.steps': ['Show steps', 'عرض الخطوات'],
  // The call check's popup when only the brand's settings are left (ChatsScreen).
  'bg.prompt.title': ['Messages and calls may arrive late', 'قد تتأخر الرسائل والمكالمات'],
  'bg.prompt.body': [
    '{brand} phones stop apps in the background unless you allow it. It takes a minute.',
    'توقف هواتف {brand} التطبيقات في الخلفية ما لم تسمح بذلك. يستغرق الأمر دقيقة.',
  ],
  'bg.prompt.open': ['Show me how', 'أرني كيف'],

  // ---- the General requests bot (RequestsBar, GeneralRequestSheet) ----
  'gr.bot.name': ['General requests', 'الطلبات العامة'],
  'gr.bot.role': ['Send a General Request to ERP', 'إرسال طلب عام إلى النظام'],
  'gr.bot.status': ['Tap New request to send one', 'اضغط طلب جديد لإرسال طلب'],
  'gr.new': ['New request', 'طلب جديد'],
  'gr.history': ['Request history', 'سجل الطلبات'],
  'gr.title': ['New general request', 'طلب عام جديد'],
  'gr.type': ['Request type', 'نوع الطلب'],
  'gr.description': ['What is it for?', 'ما الغرض من الطلب؟'],
  'gr.details': ['Details (optional)', 'تفاصيل (اختياري)'],
  'gr.items': ['Items', 'الأصناف'],
  'gr.description.eg': ['For example: oil change for a car', 'مثال: تغيير زيت لسيارة'],
  'gr.item.n': ['Item {n}', 'الصنف {n}'],
  'gr.item.eg': ['Name of the item', 'اسم الصنف'],
  'gr.unit': ['Unit', 'الوحدة'],
  'gr.qty.less': ['One less', 'أقل بواحد'],
  'gr.qty.more': ['One more', 'أكثر بواحد'],
  'gr.total': ['Total', 'الإجمالي'],
  'gr.sar': ['{n} SAR', '{n} ريال'],
  'gr.discard': ['Discard this request?', 'هل تريد تجاهل هذا الطلب؟'],
  'gr.discard.body': ['What you typed will be lost.', 'سيُفقد ما كتبته.'],
  'gr.discard.keep': ['Keep writing', 'متابعة الكتابة'],
  'gr.discard.yes': ['Discard', 'تجاهل'],
  'gr.photo.remove': ['Remove the photo', 'حذف الصورة'],
  'gr.qty': ['Quantity', 'الكمية'],
  'gr.price': ['Price per unit, SAR (optional)', 'سعر الوحدة بالريال (اختياري)'],
  'gr.price.hint': ['Add the price you found: the approvers see it on the card.', 'أضف السعر الذي وجدته: يراه المعتمدون في البطاقة.'],
  'gr.add.item': ['Add item', 'إضافة صنف'],
  'gr.remove': ['Remove', 'حذف'],
  'gr.photo': ['Photo', 'صورة'],
  'gr.photo.add': ['Add a photo (optional)', 'إضافة صورة (اختياري)'],
  'gr.photo.change': ['Change the photo', 'تغيير الصورة'],
  'gr.photo.choose': ['Choose photo', 'اختيار صورة'],
  'gr.photo.take': ['Take photo', 'التقاط صورة'],
  'gr.photo.camera': ['Allow the camera for Durar first.', 'اسمح لدرر باستخدام الكاميرا أولاً.'],
  'gr.photo.library': ['Allow photos for Durar first.', 'اسمح لدرر بالوصول إلى الصور أولاً.'],
  'gr.need.description': ['Write what the request is for.', 'اكتب الغرض من الطلب.'],
  'gr.need.items': ['Every item needs a name and a quantity.', 'كل صنف يحتاج اسماً وكمية.'],
  'gr.send': ['Send request', 'إرسال الطلب'],
  'gr.sent': ['Request sent', 'تم إرسال الطلب'],
  'gr.sent.body': ['{name} is in ERP. Its card follows in your General requests chat.', '{name} في النظام. ستظهر بطاقته في محادثة الطلبات العامة.'],
  'gr.failed': ['Not sent. Try again.', 'لم يُرسل. حاول مرة أخرى.'],

  // ---- the Statements bot (RequestsBar, StatementSheets, StatementCard) ----
  'soa.bot.name': ['Statements', 'كشوف الحساب'],
  'soa.bot.role': ['Customer statements, ledgers and balance confirmations', 'كشوف حساب العملاء ودفاترهم وتأكيدات الأرصدة'],
  'soa.bot.status': ['Tap New statement to request one', 'اضغط كشف جديد لطلب كشف حساب'],
  'soa.new': ['New statement', 'كشف جديد'],
  'soa.mine': ['My requests', 'طلباتي'],
  'soa.title': ['New statement request', 'طلب كشف حساب جديد'],
  'soa.list': ['My statement requests', 'طلبات كشوف الحساب'],
  'soa.none': ['No requests yet.', 'لا توجد طلبات بعد.'],
  'soa.doc.soa': ['Outstanding SOA', 'كشف الحساب المستحق'],
  'soa.doc.ledger': ['Customer Ledger', 'دفتر حساب العميل'],
  'soa.doc.balance': ['Balance Confirmation', 'تأكيد الرصيد'],
  'soa.period.range': ['{from} to {to}', 'من {from} إلى {to}'],
  'soa.period.asof': ['As of {to}', 'حتى {to}'],
  'soa.loading': ['Loading your customers…', 'جارٍ تحميل عملائك…'],
  'soa.customer': ['Customer', 'العميل'],
  'soa.customer.eg': ['Type part of the name', 'اكتب جزءاً من الاسم'],
  'soa.customer.none': ['No customer of yours has this name.', 'لا يوجد عميل لديك بهذا الاسم.'],
  'soa.customers.none': ['ERP shows no customers with invoices for you.', 'لا يظهر لك النظام عملاء لديهم فواتير.'],
  'soa.document': ['Document', 'المستند'],
  'soa.from': ['From', 'من'],
  'soa.to': ['To', 'إلى'],
  'soa.asof': ['As of', 'حتى تاريخ'],
  'soa.note': ['Note (optional)', 'ملاحظة (اختياري)'],
  'soa.left': ['You can request {n} more of this document today.', 'يمكنك طلب {n} من هذا المستند اليوم.'],
  'soa.left.none': ["You have used today's requests for this document. Try again tomorrow.", 'استنفدت طلبات اليوم لهذا المستند. حاول غداً.'],
  'soa.need.customer': ['Choose the customer from the list.', 'اختر العميل من القائمة.'],
  'soa.need.dates': ['Choose valid dates.', 'اختر تواريخ صحيحة.'],
  'soa.send': ['Send request', 'إرسال الطلب'],
  'soa.sent': ['Request sent', 'تم إرسال الطلب'],
  'soa.sent.body': ['The answer comes in your Statements chat.', 'سيصلك الرد في محادثة كشوف الحساب.'],
  'soa.sent.failed': ['ERP could not prepare it yet. The SOA Manager can see it.', 'تعذّر على النظام تجهيزه بعد. مدير الكشوف يراه.'],
  'soa.state.waiting': ['Waiting', 'بانتظار الموافقة'],
  'soa.state.you': ['Waiting for you', 'بانتظارك'],
  'soa.state.approved': ['Approved', 'تمت الموافقة'],
  'soa.state.rejected': ['Rejected', 'مرفوض'],
  'soa.state.failed': ['Not prepared', 'لم يُجهّز'],
  'soa.reason': ['Reason: {reason}', 'السبب: {reason}'],
  'soa.period': ['Period', 'الفترة'],
  'soa.note.short': ['Note', 'ملاحظة'],
  'soa.failed.why': ['ERP could not prepare it. {why}', 'تعذّر على النظام تجهيزه. {why}'],
  'soa.check.ok': ['Matches receivables: {total}', 'مطابق للذمم المدينة: {total}'],
  'soa.check.other': ['The totals agree, but ERP found other differences. Check them in ERP.', 'المجاميع متطابقة، لكن النظام وجد فروقات أخرى. راجعها في النظام.'],
  'soa.check.differs': ['Differs by {diff}: statement {statement}, receivables {receivables}', 'فرق {diff}: الكشف {statement}، الذمم {receivables}'],
  'soa.pdf': ['Open PDF', 'فتح PDF'],
  'soa.pdf.none': ['ERP has no PDF for this request. Tap Re-check.', 'لا يوجد ملف PDF لهذا الطلب. اضغط إعادة الفحص.'],
  'soa.pdf.failed': ['The PDF could not open. Try again.', 'تعذّر فتح الملف. حاول مرة أخرى.'],
  'soa.approve': ['Approve', 'موافقة'],
  'soa.approve.ask': ['Approve this statement?', 'الموافقة على هذا الكشف؟'],
  'soa.approve.body': ['The PDF goes to {who} by email and in Messenger.', 'سيُرسل ملف PDF إلى {who} بالبريد وفي الماسنجر.'],
  'soa.approve.failed': ['Not approved: ERP could not prepare the PDF.', 'لم تتم الموافقة: تعذّر على النظام تجهيز الملف.'],
  'soa.reject': ['Reject', 'رفض'],
  'soa.reject.ask': ['Reject this statement request?', 'رفض طلب الكشف هذا؟'],
  'soa.reject.reason': ['Reason. {who} reads it.', 'السبب. سيقرؤه {who}.'],
  'soa.reject.need': ['Write a reason first.', 'اكتب السبب أولاً.'],
  'soa.recheck': ['Re-check', 'إعادة الفحص'],
  'soa.recheck.failed': ['ERP still could not prepare it.', 'لا يزال النظام غير قادر على تجهيزه.'],
  'soa.approved.by': ['Approved by {who}', 'وافق عليه {who}'],
  'soa.rejected.by': ['Rejected by {who}', 'رفضه {who}'],
  'soa.notdone': ['Not done', 'لم يتم'],

  // ---- the DM Forms bot (RequestsBar, DmFormSheets); the forms' own words come from ERP ----
  'df.bot.name': ['DM Forms', 'نماذج الشركة'],
  'df.bot.role': ['Leave and other company forms', 'الإجازات ونماذج الشركة الأخرى'],
  'df.bot.status': ['Tap New request for leave, loan and more', 'اضغط طلب جديد للإجازة والسلفة وغيرها'],
  'df.new': ['New request', 'طلب جديد'],
  'df.mine': ['My requests', 'طلباتي'],
  'df.title': ['New request', 'طلب جديد'],
  'df.noforms': ['ERP has no form you can send here. Ask HR.', 'لا يوجد نموذج يمكنك إرساله هنا. راجع الموارد البشرية.'],
  'df.optional': ['{field} (optional)', '{field} (اختياري)'],
  'df.date.choose': ['Choose a day', 'اختر يوماً'],
  'df.file': ['Attach a file', 'إرفاق ملف'],
  'df.file.add': ['Add a photo or PDF', 'أضف صورة أو ملف PDF'],
  'df.file.pdf': ['Choose a PDF', 'اختيار ملف PDF'],
  'df.file.remove': ['Remove the file', 'إزالة الملف'],
  'df.file.big': ['That PDF is over 8 MB. Choose a smaller one.', 'حجم الملف أكبر من 8 ميغابايت. اختر ملفاً أصغر.'],
  'df.file.unread': ["That file can't be read.", 'تعذّرت قراءة الملف.'],
  'df.need': ['Fill in: {field}', 'املأ: {field}'],
  'df.send': ['Send request', 'إرسال الطلب'],
  'df.sent': ['Request sent', 'تم إرسال الطلب'],
  'df.sent.body': ['The answer comes in your DM Forms chat.', 'سيصلك الرد في محادثة نماذج الشركة.'],
  'df.discard': ['Discard this request?', 'تجاهل هذا الطلب؟'],
  'df.days': ['days: {n}', 'عدد الأيام: {n}'],
  'df.withdraw': ['Withdraw', 'سحب الطلب'],
  'df.withdraw.ask': ['Withdraw this request?', 'سحب هذا الطلب؟'],
  'df.withdraw.body': ['Nobody has decided it yet. It will be cancelled in ERP.', 'لم يتخذ أحد قراراً بشأنه بعد. سيتم إلغاؤه في النظام.'],

  // ---- the IT support bot (RequestsBar, TicketSheets) ----
  'tk.bot.name': ['IT support', 'الدعم التقني'],
  'tk.bot.role': ['Computer, printer, email, ERP or password problems', 'مشاكل الكمبيوتر والطابعة والبريد والنظام وكلمات المرور'],
  'tk.bot.status': ['Tap New ticket to get help', 'اضغط تذكرة جديدة لطلب المساعدة'],
  'tk.new': ['New ticket', 'تذكرة جديدة'],
  'tk.mine': ['My tickets', 'تذاكري'],
  'tk.title': ['New IT ticket', 'تذكرة دعم جديدة'],
  'tk.for': ['Who has the problem?', 'من لديه المشكلة؟'],
  'tk.for.eg': ['Me. Type a name for someone else', 'أنا. اكتب اسماً لشخص آخر'],
  'tk.nobody': ['Nobody found.', 'لا أحد بهذا الاسم.'],
  'tk.subject': ['What is the problem?', 'ما المشكلة؟'],
  'tk.subject.eg': ['For example: the printer does not print', 'مثال: الطابعة لا تطبع'],
  'tk.about': ['It is about', 'تتعلق بـ'],
  'tk.urgent': ['How urgent?', 'ما مدى الاستعجال؟'],
  'tk.details.eg': ['What happened, and any message on the screen', 'ماذا حدث، وأي رسالة ظهرت على الشاشة'],
  'tk.cat.hardware': ['Computer or device', 'جهاز أو كمبيوتر'],
  'tk.cat.software': ['Program or app', 'برنامج أو تطبيق'],
  'tk.cat.network': ['Internet or network', 'الإنترنت أو الشبكة'],
  'tk.cat.email': ['Email', 'البريد الإلكتروني'],
  'tk.cat.erp': ['ERP', 'نظام ERP'],
  'tk.cat.access': ['Password or access', 'كلمة مرور أو صلاحية'],
  'tk.cat.printer': ['Printer', 'طابعة'],
  'tk.cat.other': ['Something else', 'شيء آخر'],
  'tk.pri.low': ['Low: when there is time', 'منخفضة: عند توفر الوقت'],
  'tk.pri.medium': ['Normal', 'عادية'],
  'tk.pri.high': ['High: slows my work', 'عالية: تعطّل عملي'],
  'tk.pri.critical': ["Critical: I can't work", 'حرجة: لا أستطيع العمل'],
  'tk.state.open': ['New', 'جديدة'],
  'tk.state.assigned': ['Assigned', 'مُسندة'],
  'tk.state.progress': ['In progress', 'قيد العمل'],
  'tk.state.waiting': ['Waiting', 'بانتظار رد'],
  'tk.state.solved': ['Solved', 'محلولة'],
  'tk.state.cancelled': ['Cancelled', 'ملغاة'],
  'tk.step.opened': ['opened the ticket', 'فتح التذكرة'],
  'tk.step.assigned': ['gave it to {who}', 'أسندها إلى {who}'],
  'tk.step.started': ['started work', 'بدأ العمل'],
  'tk.step.waiting': ['needs information', 'يحتاج معلومات'],
  'tk.step.solved': ['solved it', 'حلّ المشكلة'],
  'tk.step.reply': ['wrote', 'كتب'],
  'tk.step.reopened': ['opened it again', 'أعاد فتحها'],
  'tk.step.cancelled': ['cancelled it', 'ألغاها'],
  'tk.need.person': ['Choose the person from the list, or clear the name.', 'اختر الشخص من القائمة أو امسح الاسم.'],
  'tk.need.subject': ['Write what the problem is.', 'اكتب ما المشكلة.'],
  'tk.need.category': ['Choose what it is about.', 'اختر نوع المشكلة.'],
  'tk.need.question': ['Write what you need to know first.', 'اكتب ما تحتاج معرفته أولاً.'],
  'tk.need.message': ['Write your message first.', 'اكتب رسالتك أولاً.'],
  'tk.discard': ['Discard this ticket?', 'هل تريد تجاهل هذه التذكرة؟'],
  'tk.send': ['Send ticket', 'إرسال التذكرة'],
  'tk.sent': ['Ticket sent', 'تم إرسال التذكرة'],
  'tk.sent.body': ['{name}: news about it comes in your IT support chat.', '{name}: ستصلك أخبارها في محادثة الدعم التقني.'],
  'tk.list': ['My IT tickets', 'تذاكري'],
  'tk.list.all': ['IT tickets', 'تذاكر الدعم التقني'],
  'tk.all': ['All tickets', 'كل التذاكر'],
  'tk.tab.open': ['Open', 'مفتوحة'],
  'tk.tab.solved': ['Solved', 'محلولة'],
  'tk.group.free': ['Give to someone ({n})', 'بحاجة إلى إسناد ({n})'],
  'tk.group.taken': ['In hand ({n})', 'قيد المتابعة ({n})'],
  'tk.at': ['with {who}', 'لدى {who}'],
  'tk.unassigned': ['not assigned yet', 'لم تُسند بعد'],
  'tk.none.open': ['No open tickets.', 'لا توجد تذاكر مفتوحة.'],
  'tk.none.solved': ['No solved tickets yet.', 'لا توجد تذاكر محلولة بعد.'],
  'tk.photo.sent': ['A photo was sent with this ticket.', 'أُرسلت صورة مع هذه التذكرة.'],
  'tk.from': ['From', 'من'],
  'tk.openedby': ['Opened by', 'فتحها'],
  'tk.with': ['With', 'لدى'],
  'tk.nobody.yet': ['Nobody yet', 'لا أحد بعد'],
  'tk.urgency': ['Urgency', 'الاستعجال'],
  'tk.give': ['Give it to', 'أسندها إلى'],
  'tk.move': ['Move it to', 'انقلها إلى'],
  'tk.me': ['Me', 'أنا'],
  'tk.history': ['History', 'السجل'],
  'tk.note': ['Write a message…', 'اكتب رسالة…'],
  'tk.note.reopen': ['What is still wrong? (optional)', 'ما الذي لا يزال؟ (اختياري)'],
  'tk.do.reply': ['Send message', 'إرسال الرسالة'],
  'tk.do.start': ['Start work', 'بدء العمل'],
  'tk.do.wait': ['Ask for information', 'طلب معلومات'],
  'tk.do.solve': ['Solved', 'تم الحل'],
  'tk.do.reopen': ['Reopen', 'إعادة الفتح'],
  'tk.do.cancel': ['Cancel ticket', 'إلغاء التذكرة'],
  'tk.card': ['IT ticket', 'تذكرة دعم تقني'],
  'tk.card.photo': ['Photo of the problem', 'صورة المشكلة'],
  'tk.card.open': ['Open ticket', 'فتح التذكرة'],
  'tk.link.reply': ['Reply in ticket', 'الرد في التذكرة'],
  'tk.card.assign': ['Assign', 'إسناد'],
  'tk.card.who': ['Who will do it?', 'من سيتولاها؟'],
  'tk.card.taken': ['{who} has this ticket already.', 'هذه التذكرة لدى {who} بالفعل.'],
  'tk.card.solve': ['Mark this ticket as solved?', 'هل تم حل هذه التذكرة؟'],
  'tk.card.solve.note': ['What was done? (optional) {who} reads it.', 'ماذا تم؟ (اختياري) سيقرؤه {who}.'],
  'tk.card.failed': ['Not done', 'لم يتم'],
} satisfies Record<string, readonly [Text, Text]>;

export type StringKey = keyof typeof S;

// The wording for a key, with {name} placeholders filled from params.
export function t(key: StringKey, params?: Params): string {
  const entry = S[key] as readonly [Text, Text];
  const text = entry[lang === 'ar' ? 1 : 0];
  const raw = typeof text === 'function' ? text(params || {}) : text;
  return params ? raw.replace(/\{(\w+)\}/g, (all, k) => (k in params ? String(params[k]) : all)) : raw;
}
// A list of names: "Sara, Omar" / "سارة، عمر".
export const joinNames = (names: string[]) => names.join(t('list.sep'));

// Messages that come in English from code shared with the ERP screens (session.tsx's errors and
// notices, which the ERP sign-in also reads), shown in Arabic in Messenger. Anything else (the
// server's own reasons) is shown as it came.
const KNOWN: Record<string, StringKey> = {
  'Wrong username or password.': 'err.wrong.login',
  "ERP didn't start a session. Try again.": 'err.no.session',
  "Messenger isn't turned on for your account. Ask HR to allow the chat module.": 'err.not.allowed',
  "Messenger isn't turned on for your account anymore.": 'err.not.allowed.anymore',
  'No connection. Check your network.': 'err.no.connection',
  'Your Messenger sign-in ended. Sign in again.': 'err.session.ended',
  'Messenger request failed': 'err.request.failed',
  'It needs your authenticator code.': 'err.needs.code',
  'No connection.': 'err.no.connection.short',
  "The authenticator code didn't work for it.": 'err.code.failed',
  'Your account has no chat access. Ask HR to allow the chat module.': 'err.no.chat.access',
  'Something went wrong.': 'err.something',
};
export function knownText(message: string): string {
  if (lang !== 'ar' || !message) return message;
  const key = KNOWN[message];
  if (key) return t(key);
  const monthly = /^For security, Messenger asks for your password every (\d+) days\. Sign in again\.$/.exec(message);
  if (monthly) return t('notice.monthly', {n: monthly[1]});
  const app = /^Messenger didn't sign in\. (.*)$/s.exec(message);
  if (app) return `${t('notice.not.signed')} ${knownText(app[1])}`;
  return message;
}
