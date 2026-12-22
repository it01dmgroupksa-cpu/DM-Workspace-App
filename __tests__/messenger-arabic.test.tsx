import {afterAll, afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestInstance, type ReactTestRenderer} from 'react-test-renderer';
import {Alert, Text} from 'react-native';

// Messenger in Arabic: the wording (with Arabic plurals and Western digits), the layout
// helpers that flip it right to left, and screens drawn with the phone set to Arabic.

const ME = 'me@dm.sa';
const mockConvs = new Map<string, any>([
  ['d1', {id: 'd1', kind: 'direct', peer: 'sara@dm.sa', role: 'member', pinned: false, archived: false, unread: 0, memberCount: 2, createdAt: '2026-11-01T00:00:00Z', last: {id: 'l1', sender: 'sara@dm.sa', kind: 'voice', at: '2026-12-03T08:00:00Z'}}],
  ['g1', {id: 'g1', kind: 'group', title: 'Sales', role: 'member', pinned: false, archived: false, unread: 3, memberCount: 5, createdAt: '2026-11-01T00:00:00Z', last: {id: 'l2', sender: 'omar@dm.sa', kind: 'file', file: 'visit.mp4', at: '2026-12-03T08:30:00Z'}}],
  ['a1', {id: 'a1', kind: 'group', title: 'Old', role: 'member', pinned: false, archived: true, unread: 1, memberCount: 3, createdAt: '2026-11-01T00:00:00Z'}],
]);
const mockPeople = new Map([
  ['sara@dm.sa', {user: 'sara@dm.sa', name: 'Sara Ali'}],
  ['omar@dm.sa', {user: 'omar@dm.sa', name: 'Omar Khan'}],
]);
const mockMessenger: any = {
  me: ME,
  convs: mockConvs,
  people: mockPeople,
  typing: new Map(),
  liveCalls: new Map(),
  threads: new Map<string, any>(),
  state: {ready: true, error: '', active: null, limits: {callsEnabled: true}, agent: null, connection: 'online', bots: [], generalRequests: null},
  isBlocked: () => false,
  draftOf: () => '',
  pendingCount: () => 0,
  settings: jest.fn(async () => {}),
  markChatRead: jest.fn(),
  resync: jest.fn(async () => {}),
  refreshListPresence: jest.fn(async () => {}),
  openDirect: jest.fn(async () => 'new1'),
  onCalls: jest.fn(() => () => {}),
};
jest.mock('../src/messenger/store', () => ({
  useMessenger: () => ({messenger: mockMessenger, version: 1}),
}));
jest.mock('../src/messenger/components/NowPlaying', () => ({NowPlaying: () => null}));
// The chat list's status pill needs safe-area insets; the library's own Jest mock gives them.
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
jest.mock('../src/messenger/session', () => ({useChatSession: () => ({signOut: jest.fn()})}));
jest.mock('../src/messenger/api', () => ({
  relay: jest.fn(async (operation: string) => (operation === 'calls.list' ? {calls: []} : {results: []})),
}));
jest.mock('../src/messenger/calls', () => ({
  useCalls: () => ({start: jest.fn(), join: jest.fn(), current: null}),
}));
jest.mock('../src/messenger/components/ConnectionBar', () => ({ConnectionBar: () => null}));
jest.mock('../src/messenger/components/Avatar', () => ({Avatar: () => null}));
const mockSendReport = jest.fn(async (_report: any) => {});
jest.mock('../src/messenger/blocks', () => ({
  REPORT_REASONS: ['Spam', 'Harassment or bullying', 'Hate speech', 'Threats or violence', 'Sexual or inappropriate content', 'Something else'],
  sendReport: (report: any) => mockSendReport(report),
}));

import {
  dirStyle,
  fieldAlign,
  flipIcon,
  formatTime,
  fromStart,
  inputAlign,
  joinNames,
  knownText,
  language,
  languageOfLocale,
  latinDigits,
  mirror,
  physicalAlign,
  setLanguageForTests,
  startSign,
  t,
} from '../src/messenger/i18n';
import {dayLabel, preview, systemText, typingText} from '../src/messenger/format';
import {counter} from '../src/messenger/search';
import {describeShared} from '../src/messenger/share/inbox';
import {PollCard, pollProblem} from '../src/messenger/components/Poll';
import {ReportModal} from '../src/messenger/components/ReportModal';
import {ChatsScreen} from '../src/messenger/screens/ChatsScreen';

const texts = (r: ReactTestRenderer) =>
  r.root
    .findAllByType(Text)
    .map(n => [].concat(n.props.children as any).filter(c => typeof c === 'string' || typeof c === 'number').join(''))
    .filter(Boolean);
// Presses the nearest pressable around the text.
function press(r: ReactTestRenderer, text: string) {
  let node: ReactTestInstance | null = r.root.findAllByType(Text).find(n => [].concat(n.props.children as any).join('') === text) ?? null;
  while (node && !node.props.onPress) node = node.parent;
  if (!node) throw new Error(`Nothing to press for "${text}"`);
  return act(async () => {
    await node!.props.onPress();
  });
}
const drawn: ReactTestRenderer[] = [];
const draw = (element: React.ReactElement) => {
  let r!: ReactTestRenderer;
  act(() => {
    r = create(element);
  });
  drawn.push(r);
  return r;
};
afterEach(async () => {
  await act(async () => {
    while (drawn.length) drawn.pop()!.unmount();
  });
});
afterAll(() => setLanguageForTests('en'));

describe('Messenger language', () => {
  it('follows the phone: Arabic for any Arabic locale, English otherwise; tests start in English', () => {
    expect(language()).toBe('en');
    expect(t('chats')).toBe('Chats');
    for (const locale of ['ar', 'ar-SA', 'ar_AE', 'AR-eg']) expect(languageOfLocale(locale)).toBe('ar');
    for (const locale of ['en-US', 'en', 'fr-FR', 'arn-CL', 'ur-PK', '']) expect(languageOfLocale(locale)).toBe('en');
  });
});

describe('Messenger in Arabic', () => {
  beforeEach(() => setLanguageForTests('ar'));

  it('counts in Arabic: zero, one, two, three to ten, eleven to ninety-nine, a hundred', () => {
    const members = [0, 1, 2, 3, 10, 11, 99, 100, 103].map(n => t('members', {n}));
    expect(members).toEqual([
      'لا أعضاء',
      'عضو واحد',
      'عضوان',
      '3 أعضاء',
      '10 أعضاء',
      '11 عضواً',
      '99 عضواً',
      '100 عضو',
      '103 أعضاء',
    ]);
    expect(t('messages', {n: 2})).toBe('رسالتان');
    expect(t('calls.count', {n: 5})).toBe('5 مكالمات');
    expect(t('x.of.y', {i: 3, n: 17})).toBe('3 من 17');
    expect(joinNames(['سارة', 'عمر'])).toBe('سارة، عمر');
  });

  it('keeps Western digits in dates and times', () => {
    expect(latinDigits('٠١٢٣٤٥٦٧٨٩ ۱۲')).toBe('0123456789 12');
    const clock = formatTime(new Date(2026, 11, 5, 9, 5), {hour: 'numeric', minute: '2-digit'});
    expect(clock).toMatch(/\d/);
    expect(clock).not.toMatch(/[٠-٩۰-۹]/);
    expect(dayLabel(new Date().toISOString())).toBe('اليوم');
    expect(dayLabel(new Date(Date.now() - 86_400_000).toISOString())).toBe('أمس');
  });

  it('writes events, previews and typing in Arabic', () => {
    const event = (sender: string, e: object) => systemText({sender, body: JSON.stringify(e)}, ME, mockPeople);
    expect(event(ME, {event: 'created', title: 'Sales'})).toBe('أنشأتَ المجموعة "Sales"');
    expect(event('sara@dm.sa', {event: 'added', users: [ME]})).toBe('Sara Ali أضافك');
    expect(event('sara@dm.sa', {event: 'added', users: ['omar@dm.sa', ME]})).toBe('Sara Ali أضاف Omar Khan، أنت');
    expect(event(ME, {event: 'call', video: true, reason: 'missed', seconds: 0, busy: true})).toBe('مكالمة فيديو · مشغول');
    expect(event('sara@dm.sa', {event: 'call', video: false, reason: 'missed'})).toBe('مكالمة صوتية فائتة من Sara Ali');
    expect(preview(mockConvs.get('d1'), ME, mockPeople)).toBe('🎤 رسالة صوتية');
    expect(typingText(['sara@dm.sa'], mockPeople, false)).toBe('جارٍ الكتابة…');
    expect(typingText(['sara@dm.sa', 'omar@dm.sa', 'x@dm.sa'], mockPeople, true)).toBe('3 أشخاص يكتبون…');
    expect(counter(2, 17)).toBe('3 من 17');
    expect(counter(-1, 0)).toBe('لا توجد نتائج');
    const file = (mime: string) => ({uri: 'file:///x', name: 'x', mime, size: 1}) as any;
    expect(describeShared({files: [file('image/jpeg'), file('image/png'), file('application/pdf')], text: 'hi'})).toBe(
      'صورتان، ملف واحد ورسالة',
    );
  });

  it('shows known English messages in Arabic and passes others through', () => {
    expect(knownText('Wrong username or password.')).toBe('اسم المستخدم أو كلمة المرور غير صحيحة.');
    expect(knownText('For security, Messenger asks for your password every 30 days. Sign in again.')).toBe(
      'حفاظاً على الأمان، تطلب مراسلة درر كلمة المرور كل 30 يوماً. سجّل الدخول مجدداً.',
    );
    expect(knownText('The server said no.')).toBe('The server said no.');
    expect(pollProblem('', ['a', 'b'])).toBe('اكتب سؤال الاستطلاع.');
  });

  it('lays out right to left: start and end swap, pointing icons face the other way', () => {
    expect(dirStyle()).toEqual({direction: 'rtl'});
    expect(mirror()).toEqual({transform: [{scaleX: -1}]});
    expect(flipIcon('chevron-forward')).toBe('chevron-back');
    expect(physicalAlign('right')).toBe('left');
    expect(inputAlign(null)).toBe('right');
    expect(fieldAlign('')).toEqual({textAlign: 'right'});
    expect(fieldAlign('مرحبا')).toEqual({textAlign: 'right'});
    expect(fieldAlign('  42 Hello')).toEqual({textAlign: 'left'});
    expect(startSign()).toBe(-1);
    expect(fromStart(25, 100)).toBe(0.75);
    setLanguageForTests('en');
    expect([dirStyle(), mirror(), fieldAlign(''), startSign(), fromStart(25, 100)]).toEqual([undefined, undefined, undefined, 1, 0.25]);
  });

  it('draws the chat list in Arabic', async () => {
    const navigation: any = {
      navigate: jest.fn(),
      canGoBack: () => false,
      goBack: jest.fn(),
      isFocused: () => true,
      addListener: jest.fn(() => () => {}),
    };
    const r = draw(<ChatsScreen navigation={navigation} route={{} as any} />);
    await act(async () => {});
    const shown = texts(r);
    expect(shown).toEqual(expect.arrayContaining(['مراسلة درر', 'الكل', 'غير المقروءة', 'المجموعات', 'المؤرشفة', '🎤 رسالة صوتية']));
    expect(shown).not.toContain('All');
    expect(shown).not.toContain('Archived');
  });

  it('draws a poll card in Arabic', () => {
    const m: any = {
      id: 'm1',
      conversationId: 'c1',
      sender: 'sara@dm.sa',
      kind: 'poll',
      body: 'الغداء؟',
      createdAt: '2026-12-02T10:00:00Z',
      reactions: [],
      poll: {multiple: false, options: [{id: 0, text: 'رز'}, {id: 1, text: 'بيتزا'}], votes: [{user: 'sara@dm.sa', option: 0}]},
    };
    const r = draw(<PollCard m={m} me={ME} people={mockPeople} canVote onVote={() => {}} />);
    expect(texts(r)).toEqual(expect.arrayContaining(['اختر خياراً واحداً', 'عرض الأصوات · شخص واحد']));
    const labels = r.root.findAll(n => typeof n.props.accessibilityLabel === 'string').map(n => n.props.accessibilityLabel);
    expect(labels).toEqual(expect.arrayContaining(['رز، صوت واحد', 'بيتزا، لا أصوات']));
  });

  it('reports in Arabic, and HR still gets the reason in English', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const r = draw(
      <ReportModal target={{user: 'sara@dm.sa', name: 'Sara Ali'}} blocked={false} onBlock={async () => {}} onClose={() => {}} />,
    );
    expect(texts(r)).toEqual(expect.arrayContaining(['الإبلاغ عن Sara Ali', 'رسائل مزعجة', 'تحرش أو تنمّر', 'إلغاء']));
    await press(r, 'رسائل مزعجة');
    await press(r, 'إبلاغ');
    expect(mockSendReport).toHaveBeenCalledWith(expect.objectContaining({type: 'User', reason: 'Spam'}));
    expect(alert).toHaveBeenCalledWith('شكراً على الإبلاغ', expect.any(String), expect.any(Array));
    alert.mockRestore();
  });
});
