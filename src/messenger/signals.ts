import {currentSession, erpCall} from './session';
import {t as say} from './i18n';
import {withStatus} from './errors';
import type {Lang} from '../twoFactor';

// CEO signal cards. A signal the CEO (or an assigner, on the CEO's behalf) gave to someone
// arrives from the CEO's account as a card; the panel keeps its snapshot current from ERP.
// Only the person it was sent to gets the button, and only while it is open: it calls ERP's
// ceo_signals "done" with Messenger's ERP session, so ERP checks the signal is theirs.
export type SignalApproval = {
  doctype: 'CEO Signal';
  name: string;
  ref: string;
  mode: 'assign' | 'justify';
  to: string;
  kind: string;
  title: string;
  why: string;
  action?: string | null;
  note?: string | null;
  department?: string | null;
  subject?: {doctype: string; name: string} | null;
  // the documents behind the signal, by doctype (the subject first); older cards have only the subject
  sources?: {doctype: string; names: string[]}[] | null;
  cameBack?: number;
  state: 'open' | 'done' | 'back' | 'closed';
  // when they pressed Acknowledge: still open, they have it and it is not finished
  ackOn?: string | null;
  doneBy?: string | null;
  doneOn?: string | null;
  doneNote?: string | null;
  closedReason?: string | null;
  sentOn: string;
};

const T = {
  en: {
    kinds: {Risk: 'Risk', Opportunity: 'Opportunity', Anomaly: 'Anomaly', Recommendation: 'Recommendation', 'Financial Comment': 'Financial comment'} as Record<string, string>,
    toAction: 'To action',
    toJustify: 'Justification needed',
    actioned: 'Actioned',
    justified: 'Justified',
    back: 'Came back · no longer assigned',
    closed: 'Closed',
    why: 'Why',
    suggested: 'Suggested action',
    documents: 'Documents',
    cameBack: 'Came back',
    times: (n: number) => `${n} time${n > 1 ? 's' : ''}`,
    whatDone: 'What was done',
    justification: 'Justification',
    acknowledged: 'Acknowledged',
    ackButton: 'Acknowledge',
    actionedButton: 'Actioned',
    justifyButton: 'Send justification',
    askDone: 'What did you do?',
    askJustify: 'Your justification',
    send: 'Send',
    cancel: 'Cancel',
    tooShort: 'Write at least 10 characters.',
    notDone: 'Not done',
    tryAgain: 'Try again.',
  },
  ar: {
    kinds: {Risk: 'مخاطرة', Opportunity: 'فرصة', Anomaly: 'حالة غير معتادة', Recommendation: 'توصية', 'Financial Comment': 'ملاحظة مالية'} as Record<string, string>,
    toAction: 'للتنفيذ',
    toJustify: 'مطلوب تبرير',
    actioned: 'تم التنفيذ',
    justified: 'تم التبرير',
    back: 'عاد للظهور · لم يعد مسندًا',
    closed: 'مغلق',
    why: 'السبب',
    suggested: 'الإجراء المقترح',
    documents: 'المستندات',
    cameBack: 'عاد للظهور',
    times: (n: number) => `${n} مرة`,
    whatDone: 'ما تم',
    justification: 'التبرير',
    acknowledged: 'تم تأكيد الاطلاع',
    ackButton: 'تأكيد الاطلاع',
    actionedButton: 'تم التنفيذ',
    justifyButton: 'إرسال التبرير',
    askDone: 'ماذا فعلت؟',
    askJustify: 'تبريرك',
    send: 'إرسال',
    cancel: 'إلغاء',
    tooShort: 'اكتب 10 أحرف على الأقل.',
    notDone: 'لم يتم',
    tryAgain: 'حاول مرة أخرى.',
  },
};
export const signalText = (lang: Lang = 'en') => T[lang];

// The badge: what the card waits for, or how it ended. tone: ok (green), no (red) or none.
export function signalState(a: SignalApproval, lang: Lang = 'en'): {label: string; tone: 'ok' | 'no' | ''} {
  const t = T[lang];
  if (a.state === 'done') return {label: a.mode === 'justify' ? t.justified : t.actioned, tone: 'ok'};
  if (a.state === 'back') return {label: t.back, tone: 'no'};
  if (a.state === 'closed') return {label: a.closedReason || t.closed, tone: ''};
  if (a.ackOn) return {label: t.acknowledged, tone: ''};
  return {label: a.mode === 'justify' ? t.toJustify : t.toAction, tone: ''};
}

// One line per doctype, "Sales Invoice: ACC-SINV-1, ACC-SINV-2", so the assignee can search ERP for each.
export function signalDocuments(a: Pick<SignalApproval, 'sources' | 'subject'>): string {
  const groups = a.sources?.length ? a.sources : a.subject ? [{doctype: a.subject.doctype, names: [a.subject.name]}] : [];
  return groups.map(g => `${g.doctype}: ${g.names.join(', ')}`).join('\n');
}

export function signalLines(a: SignalApproval, lang: Lang = 'en'): [string, string][] {
  const t = T[lang];
  const done = a.state === 'done' ? [a.doneNote, [a.doneBy, a.doneOn].filter(Boolean).join(' · ')].filter(Boolean).join('\n') : '';
  const lines: [string, string | null | undefined][] = [
    [t.why, a.why],
    [t.suggested, a.action],
    [t.documents, signalDocuments(a)],
    [t.cameBack, a.cameBack ? t.times(a.cameBack) : ''],
    [t.acknowledged, a.ackOn],
    [a.mode === 'justify' ? t.justification : t.whatDone, done],
  ];
  return lines.filter((l): l is [string, string] => !!l[1]);
}

// The button shows only for the person it was sent to, while it waits for them.
export const canAnswerSignal = (a: Pick<SignalApproval, 'to' | 'state'>, me: string) => !!me && a.to === me && a.state === 'open';

export async function answerSignal(a: Pick<SignalApproval, 'name' | 'ref'>, note: string) {
  const text = note.trim();
  if (text.length < 10) throw new Error(T.en.tooShort);
  return callSignals({action: 'done', name: a.name, ref: a.ref, note: text.slice(0, 1500)});
}

// "I have read this and take it on": the card stays open; ERP's follow-ups count from here.
export const acknowledgeSignal = (a: Pick<SignalApproval, 'name'>) => callSignals({action: 'ack', name: a.name});

async function callSignals(args: Record<string, string>) {
  const sid = currentSession()?.sid;
  if (!sid) throw new Error(say('sign.in.to.messenger'));
  try {
    return (await erpCall('ceo_signals', args, sid)).message;
  } catch (error: any) {
    throw withStatus(error.message, error.status ?? 0);
  }
}
