import {currentSession, erpCall} from './session';
import {t as say} from './i18n';
import {withStatus} from './errors';
import {when} from './documents';
import type {Lang} from '../twoFactor';

// A sample board request (ERP Sample Board Order) for the board maker (Irfan): the board picture the salesman drew,
// with Prepared / Reject. The panel keeps the card's snapshot current; the buttons call ERP's
// durar_sample_board_decide as the person pressing (the first decision stands; a second press answers it).
// Spec: ceopanel docs/superpowers/specs/2026-12-20-sample-board-request-design.md
export type SampleBoardData = {
  doctype: 'Sample Board Order';
  name: string;
  state: 'Requested' | 'Prepared' | 'Rejected';
  modified: string;
  customer: string;
  customerName?: string | null;
  project?: string | null;
  size: 'Small' | 'Medium' | 'Large';
  note?: string | null;
  items: {code: string; name?: string | null}[];
  owner: {user: string; name?: string | null};
  decidedBy?: {user: string; name?: string | null} | null;
  decidedOn?: string | null;
  reason?: string | null;
};

export const isSampleBoard = (a: unknown): a is SampleBoardData =>
  !!a && typeof a === 'object' && (a as any).doctype === 'Sample Board Order' && Array.isArray((a as any).items);

const T = {
  en: {
    title: 'Sample board',
    waiting: 'Waiting for you',
    prepared: 'Prepared',
    rejected: 'Rejected',
    reject: 'Reject',
    rejectConfirm: 'Reject the request',
    cancel: 'Cancel',
    askTitle: 'Reject this sample board request?',
    askBody: 'The salesman is told it was rejected.',
    reasonPlaceholder: 'Reason (optional)',
    from: 'From',
    note: 'Note',
    items: 'Items',
    reason: 'Reason',
    notDone: 'Not done',
    tryAgain: 'Try again.',
    tapToOpen: 'Tap to open the card',
    fold: 'Fold the card',
    alreadyPrepared: 'Already marked prepared. The card will update.',
    alreadyRejected: 'Already rejected. The card will update.',
    board: (size: string) => `${size} board`,
    count: (n: number) => (n === 1 ? '1 item' : `${n} items`),
    preparedBy: (who: string) => `Prepared by ${who}`,
    rejectedBy: (who: string) => `Rejected by ${who}`,
  },
  ar: {
    title: 'لوحة عينات',
    waiting: 'بانتظارك',
    prepared: 'تم التجهيز',
    rejected: 'مرفوض',
    reject: 'رفض',
    rejectConfirm: 'رفض الطلب',
    cancel: 'إلغاء',
    askTitle: 'رفض طلب لوحة العينات هذا؟',
    askBody: 'سيُبلَّغ مندوب المبيعات بالرفض.',
    reasonPlaceholder: 'السبب (اختياري)',
    from: 'من',
    note: 'ملاحظة',
    items: 'الأصناف',
    reason: 'السبب',
    notDone: 'لم يتم',
    tryAgain: 'حاول مرة أخرى.',
    tapToOpen: 'اضغط لفتح البطاقة',
    fold: 'طي البطاقة',
    alreadyPrepared: 'سبق تعليمها كمجهّزة. ستتحدّث البطاقة.',
    alreadyRejected: 'سبق رفضها. ستتحدّث البطاقة.',
    board: (size: string) => `لوحة ${size === 'Small' ? 'صغيرة' : size === 'Medium' ? 'متوسطة' : 'كبيرة'}`,
    count: (n: number) => (n === 1 ? 'صنف واحد' : `${n} أصناف`),
    preparedBy: (who: string) => `جهّزها ${who}`,
    rejectedBy: (who: string) => `رفضها ${who}`,
  },
};
export const sampleBoardText = (lang: Lang = 'en') => T[lang];

// "Medium board · 5 items · ACME Contracting · Tower A"; no project (the dashboard stopped asking 2026-12-20): left out.
export function boardLine(a: SampleBoardData, lang: Lang = 'en') {
  const t = T[lang];
  return [t.board(a.size), t.count(a.items.length), a.customerName || a.customer, a.project].filter(Boolean).join(' · ');
}

// "Prepared by Irfan Ali · 20 Dec 16:05"; nothing while it waits.
export function decidedLine(a: SampleBoardData, lang: Lang = 'en') {
  if (a.state === 'Requested') return '';
  const t = T[lang];
  const who = a.decidedBy?.name || a.decidedBy?.user || '';
  return [a.state === 'Prepared' ? t.preparedBy(who) : t.rejectedBy(who), when(a.decidedOn)].filter(Boolean).join(' · ');
}

export async function decideSampleBoard(name: string, action: 'Prepared' | 'Rejected', reason = '') {
  const sid = currentSession()?.sid;
  if (!sid) throw new Error(say('sign.in.to.messenger'));
  const why = action === 'Rejected' ? reason.trim().slice(0, 1000) : '';
  try {
    return (await erpCall<{status: string; already: boolean}>('durar_sample_board_decide', {name, action, reason: why}, sid)).message;
  } catch (error: any) {
    throw withStatus(error.message, error.status ?? 0);
  }
}
