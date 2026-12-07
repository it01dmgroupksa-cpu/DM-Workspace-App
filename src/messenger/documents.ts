import {currentSession, erpCall} from './session';
import {withStatus} from './errors';
import {ERP_ORIGIN} from './config';
import type {Lang} from '../twoFactor';

// Document approval cards: a Sales Order, Quotation, Purchase Order or Vehicle Expense Request
// in its approvals group. The panel keeps the snapshot current from ERP. The face stays short;
// Items, Account, PDF and History (Details and Receipt for a vehicle) open in a sheet. Only the
// people ERP names in `actors` get buttons, and each runs ERP's durar_doc_approval_decide with
// Messenger's own ERP session, so ERP checks the role, the limit and the reason.
export type DocLine = {
  code?: string | null;
  name?: string | null;
  qty: number;
  uom?: string | null;
  kg?: number | null;
  rate: number;
  net: number;
  perKg?: number | null;
};
type Person = {user: string; name: string} | null | undefined;
export type DocumentApproval = {
  kind: 'document';
  doctype: 'Sales Order' | 'Quotation' | 'Purchase Order' | 'Vehicle Expense Request';
  name: string;
  state: string;
  date?: string | null;
  currency?: string | null;
  total: number;
  baseTotal?: number | null; // SAR, what the limits use, when the document is in USD, AED, ...
  partyName?: string | null;
  division?: string | null;
  paymentTerms?: string | null;
  schedule?: {due?: string | null}[];
  note?: string | null;
  rejectBlocked?: string | null;
  actors?: Partial<Record<DocAction, string[]>>;
  approvals?: {
    checked?: Person; checkedOn?: string | null;
    division?: Person; divisionOn?: string | null;
    ceo?: Person; ceoOn?: string | null;
    rejected?: Person; rejectedOn?: string | null;
    sentBack?: Person; sentBackOn?: string | null;
  };
  // The CEO sent it back: on the cancelled document its amended copy, on the copy the old one.
  sentBackAs?: string | null;
  amendedFrom?: string | null;
  owner?: Person;
  history?: {state: string; by?: Person; at?: string | null}[];
  lines?: DocLine[];
  lineCount?: number | null;
  weighedLines?: number;
  totalKg?: number | null;
  account?: {
    party: string;
    partyType: 'Customer' | 'Supplier';
    outstanding: number;
    overdue: number;
    lastPaymentDate?: string | null;
    lastPaymentAmount?: number | null;
  } | null;
  vehicle?: {plate: string; category?: string | null; details?: string | null; invoiceNo?: string | null; receipt?: string | null} | null;
};
export type DocAction = 'Approve' | 'Reject' | 'CEO Reject';
export type DocPopup = 'items' | 'account' | 'pdf' | 'cost' | 'history' | 'details' | 'receipt';
export const isDocumentApproval = (a: unknown): a is DocumentApproval =>
  !!a && typeof a === 'object' && (a as {kind?: unknown}).kind === 'document';

const T = {
  en: {
    titles: {'Sales Order': 'Sales order', Quotation: 'Quotation', 'Purchase Order': 'Purchase order', 'Vehicle Expense Request': 'Vehicle expense'},
    states: {
      'Pending Check': 'Waiting for the check',
      'Pending Division Approval': 'Waiting for approval',
      'Pending CEO Approval': 'Waiting for the CEO',
      Approved: 'Approved',
      ApprovedCeo: 'Approved by the CEO',
      Rejected: 'Rejected',
      'Sent Back by CEO': 'Sent back by the CEO',
    } as Record<string, string>,
    customer: 'Customer', supplier: 'Supplier', vehicle: 'Vehicle', amount: 'Amount', date: 'Date',
    total: 'Total', withVat: 'with VAT', weight: 'Weight', noWeights: 'No weights in ERP',
    weighed: (n: number, of: number) => `${n} of ${of} lines weighed`,
    terms: 'Terms', due: 'due', overdue: 'Overdue', checkedBy: 'Checked by', approvedBy: 'Approved by',
    ceo: 'CEO', rejectedBy: 'Rejected by', reason: 'Reason', reject: 'Reject',
    sentBackBy: 'Sent back by', now: 'Now', waitingAgain: (name: string) => `${name}, waiting for approval again`, replaces: 'Replaces',
    blocked: (why: string) => `Not possible any more: already ${why}`,
    popups: {items: 'Items', account: 'Account', pdf: 'PDF', cost: 'Cost calculator', history: 'History', details: 'Details', receipt: 'Receipt'} as Record<DocPopup, string>,
    noQuotation: 'This sales order was not made from a quotation.',
    noCost: (quotations: string) => `No cost calculator for ${quotations}.`,
    costFor: (quotation: string, updated: string) => `for ${quotation} · updated ${updated}`,
    item: 'Item', qty: 'Qty', rate: 'Rate', net: 'Net', perKg: 'Per kg', noWeight: 'no weight',
    perKgHint: "Per kg = the line's amount before VAT ÷ its weight.",
    moreLines: (shown: number, all: number) => `Showing ${shown} of ${all} lines; the rest are in ERP.`,
    outstanding: 'Outstanding', lastPayment: 'Last payment', none: 'None', paymentHistory: 'Payment history in ERP',
    invoice: 'Invoice', requestedBy: 'Requested by', noAccount: 'No account to show.',
    approve: 'Approve', sendBack: 'Send back', cancel: 'Cancel', close: 'Close',
    reasonPlaceholder: 'Reason (required)', needReason: 'Write the reason first.',
    confirm: (name: string) => `Approve ${name}?`, confirmBody: 'ERP records the approval under your name.',
    notDone: 'Not done', tryAgain: 'Try again.',
    pdfFailed: "ERP didn't send the PDF. Try again.", noPdfApp: 'No app on this phone opens PDFs. Install Google Drive or a PDF viewer.',
  },
  ar: {
    titles: {'Sales Order': 'أمر بيع', Quotation: 'عرض سعر', 'Purchase Order': 'أمر شراء', 'Vehicle Expense Request': 'مصروف مركبة'},
    states: {
      'Pending Check': 'بانتظار التدقيق',
      'Pending Division Approval': 'بانتظار الموافقة',
      'Pending CEO Approval': 'بانتظار الرئيس التنفيذي',
      Approved: 'تمت الموافقة',
      ApprovedCeo: 'وافق الرئيس التنفيذي',
      Rejected: 'مرفوض',
      'Sent Back by CEO': 'أعاده الرئيس التنفيذي للموافقة',
    } as Record<string, string>,
    customer: 'العميل', supplier: 'المورد', vehicle: 'المركبة', amount: 'المبلغ', date: 'التاريخ',
    total: 'الإجمالي', withVat: 'شامل الضريبة', weight: 'الوزن', noWeights: 'لا أوزان في ERP',
    weighed: (n: number, of: number) => `${n} من ${of} بنود موزونة`,
    terms: 'الشروط', due: 'الاستحقاق', overdue: 'متأخر', checkedBy: 'دققه', approvedBy: 'وافق',
    ceo: 'الرئيس التنفيذي', rejectedBy: 'رفضه', reason: 'السبب', reject: 'الرفض',
    sentBackBy: 'أعاده', now: 'الآن', waitingAgain: (name: string) => `${name} بانتظار الموافقة مجدداً`, replaces: 'بدلاً من',
    blocked: (why: string) => `لم يعد ممكناً: تم ${why}`,
    popups: {items: 'البنود', account: 'الحساب', pdf: 'PDF', cost: 'حاسبة التكلفة', history: 'السجل', details: 'التفاصيل', receipt: 'الإيصال'} as Record<DocPopup, string>,
    noQuotation: 'أمر البيع هذا لم يُنشأ من عرض سعر.',
    noCost: (quotations: string) => `لا توجد حاسبة تكلفة لـ ${quotations}.`,
    costFor: (quotation: string, updated: string) => `لـ ${quotation} · حُدّثت ${updated}`,
    item: 'الصنف', qty: 'الكمية', rate: 'السعر', net: 'الصافي', perKg: 'للكيلو', noWeight: 'بلا وزن',
    perKgHint: 'للكيلو = مبلغ البند قبل الضريبة ÷ وزنه.',
    moreLines: (shown: number, all: number) => `عرض ${shown} من ${all} بنود؛ البقية في ERP.`,
    outstanding: 'المستحق', lastPayment: 'آخر دفعة', none: 'لا يوجد', paymentHistory: 'سجل الدفعات في ERP',
    invoice: 'الفاتورة', requestedBy: 'الطالب', noAccount: 'لا يوجد حساب لعرضه.',
    approve: 'موافقة', sendBack: 'إعادة للموافقة', cancel: 'إلغاء', close: 'إغلاق',
    reasonPlaceholder: 'السبب (مطلوب)', needReason: 'اكتب السبب أولاً.',
    confirm: (name: string) => `الموافقة على ${name}؟`, confirmBody: 'يسجّل ERP الموافقة باسمك.',
    notDone: 'لم يتم', tryAgain: 'حاول مرة أخرى.',
    pdfFailed: 'لم يرسل ERP ملف PDF. حاول مرة أخرى.', noPdfApp: 'لا يوجد تطبيق على هذا الهاتف يفتح ملفات PDF. ثبّت Google Drive أو قارئ PDF.',
  },
};
export const documentText = (lang: Lang = 'en') => T[lang];

export const money = (n?: number | null, currency?: string | null) =>
  n == null ? '' : `${Number(n).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})} ${currency || 'SAR'}`;
export const num = (n?: number | null, places = 2) => (n == null ? '' : Number(n).toLocaleString('en-US', {maximumFractionDigits: places}));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// "16 Dec": the same on every phone, whatever its locale data.
export const day = (iso?: string | null) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}` : iso || '';
};
export const when = (iso?: string | null) => (iso ? `${day(iso)} ${iso.slice(11, 16)}`.trim() : '');

export function docState(a: DocumentApproval, lang: Lang = 'en') {
  const t = T[lang];
  const key = a.state === 'Approved' && a.approvals?.ceo ? 'ApprovedCeo' : a.state;
  const tone: 'ok' | 'no' | null = a.state === 'Approved' ? 'ok' : a.state === 'Rejected' || a.state === 'Sent Back by CEO' ? 'no' : null;
  return {label: t.states[key] || a.state, tone};
}

const ACTIONS: DocAction[] = ['Approve', 'Reject', 'CEO Reject'];
// The buttons this person gets now: only what ERP named them for.
export const docActions = (a: DocumentApproval, user?: string | null): DocAction[] =>
  user ? ACTIONS.filter(action => (a.actors?.[action] || []).includes(user)) : [];

export const docPopups = (a: DocumentApproval): DocPopup[] =>
  a.vehicle
    ? (['details', 'receipt', 'history'] as DocPopup[]).filter(k => k !== 'receipt' || !!a.vehicle?.receipt)
    : COST_DOCTYPES.includes(a.doctype)
      ? ['items', 'account', 'pdf', 'cost', 'history']
      : ['items', 'account', 'pdf', 'history'];

// A Sales Order's or Quotation's Quotation Cost Calculator (QCC-…), looked up in ERP when the popup opens,
// with the Messenger ERP session (so ERP applies the viewer's permissions, and one made after the card was
// sent shows too). A Sales Order finds its quotation(s) on its item rows; a quotation can have several.
const COST_DOCTYPES: DocumentApproval['doctype'][] = ['Sales Order', 'Quotation'];
export type CostSheet = {name: string; quotation_name: string; modified?: string | null};
export async function docCostSheets(a: Pick<DocumentApproval, 'doctype' | 'name'>) {
  const sid = currentSession()?.sid;
  if (!sid) throw new Error('Sign in to Messenger.');
  let quotations = [a.name];
  if (a.doctype === 'Sales Order') {
    const rows = (
      await erpCall(
        'frappe.client.get_list',
        {doctype: 'Sales Order Item', parent: 'Sales Order', filters: {parent: a.name}, fields: ['prevdoc_docname'], limit_page_length: 0},
        sid,
      )
    ).message as {prevdoc_docname?: string | null}[] | undefined;
    quotations = [...new Set((rows || []).map(r => r.prevdoc_docname).filter((q): q is string => !!q))];
  }
  if (!quotations.length) return {quotations, sheets: [] as CostSheet[]};
  const sheets = (
    await erpCall(
      'frappe.client.get_list',
      {
        doctype: 'Quotation Cost Calculator',
        filters: [['quotation_name', 'in', quotations]],
        fields: ['name', 'quotation_name', 'modified'],
        order_by: 'modified desc',
        limit_page_length: 20,
      },
      sid,
    )
  ).message as CostSheet[] | undefined;
  return {quotations, sheets: sheets || []};
}
export const costSheetUrl = (name: string) => `${ERP_ORIGIN}/app/quotation-cost-calculator/${encodeURIComponent(name)}`;

// The card's face: what the CEO needs at a glance. [label, value, red?]
export function docFace(a: DocumentApproval, lang: Lang = 'en'): [string, string, boolean?][] {
  const t = T[lang];
  const rows: [string, string, boolean?][] = [];
  if (a.vehicle) {
    rows.push([t.vehicle, [a.vehicle.plate, a.vehicle.category].filter(Boolean).join(' · ')]);
    rows.push([t.amount, money(a.total, a.currency)]);
    if (a.date) rows.push([t.date, day(a.date)]);
  } else {
    rows.push([a.doctype === 'Purchase Order' ? t.supplier : t.customer, [a.partyName, a.division].filter(Boolean).join(' · ')]);
    const sar = a.currency && a.currency !== 'SAR' && a.baseTotal != null ? ` · ≈ ${money(a.baseTotal, 'SAR')}` : '';
    rows.push([t.total, `${money(a.total, a.currency)} ${t.withVat}${sar}`]);
    const lines = a.lines || [];
    if (a.totalKg != null) {
      const part = (a.weighedLines ?? 0) < lines.length ? ` · ${t.weighed(a.weighedLines ?? 0, lines.length)}` : '';
      rows.push([t.weight, `${num(a.totalKg)} kg${part}`]);
    } else if (lines.length) rows.push([t.weight, t.noWeights]);
    const due = a.schedule?.[0]?.due;
    if (a.paymentTerms || due) rows.push([t.terms, [a.paymentTerms, due && `${t.due} ${day(due)}`].filter(Boolean).join(' · ')]);
    if ((a.account?.overdue ?? 0) > 0) rows.push([t.overdue, money(a.account!.overdue, a.currency), true]);
  }
  const ap = a.approvals || {};
  if (ap.checked) rows.push([t.checkedBy, `${ap.checked.name} · ${when(ap.checkedOn)}`]);
  if (ap.division) rows.push([t.approvedBy, `${ap.division.name} · ${when(ap.divisionOn)}`]);
  if (ap.ceo) rows.push([t.ceo, `${ap.ceo.name} · ${when(ap.ceoOn)}`]);
  if (ap.rejected) rows.push([t.rejectedBy, `${ap.rejected.name} · ${when(ap.rejectedOn)}`]);
  if (ap.sentBack) rows.push([t.sentBackBy, `${ap.sentBack.name} · ${when(ap.sentBackOn)}`]);
  if (a.note && (a.state === 'Rejected' || ap.sentBack)) rows.push([t.reason, a.note]);
  if (a.sentBackAs) rows.push([t.now, t.waitingAgain(a.sentBackAs)]);
  if (a.amendedFrom) rows.push([t.replaces, a.amendedFrom]);
  if (a.state === 'Approved' && a.rejectBlocked) rows.push([t.sendBack, t.blocked(a.rejectBlocked)]);
  return rows;
}

// ERP pages behind the session: the PDF, the receipt photo, payment history.
const withSid = (url: string) => {
  const sid = currentSession()?.sid;
  return sid ? `${url}${url.includes('?') ? '&' : '?'}sid=${encodeURIComponent(sid)}` : url;
};
// The PDF ERP's own PDF button makes (default print format, letterhead), not /printview: that is the
// desktop print preview, with no pages and the footer pinned over the content.
export const docPdfUrl = (a: DocumentApproval) =>
  withSid(
    `${ERP_ORIGIN}/api/method/frappe.utils.print_format.download_pdf?doctype=${encodeURIComponent(a.doctype)}&name=${encodeURIComponent(a.name)}&no_letterhead=0`,
  );
export const receiptUrl = (path?: string | null) =>
  !path ? '' : withSid(/^https?:/.test(path) ? path : `${ERP_ORIGIN}${path.startsWith('/') ? '' : '/'}${path}`);
export const paymentHistoryUrl = (acc: NonNullable<DocumentApproval['account']>) =>
  `${ERP_ORIGIN}/app/payment-entry?party_type=${encodeURIComponent(acc.partyType)}&party=${encodeURIComponent(acc.party)}`;

export async function decideDocument(a: Pick<DocumentApproval, 'doctype' | 'name'>, action: DocAction, reason = '') {
  const sid = currentSession()?.sid;
  if (!sid) throw new Error('Sign in to Messenger.');
  const why = reason.trim().slice(0, 1000);
  if (action !== 'Approve' && !why) throw new Error('Write the reason first.');
  try {
    return (await erpCall('durar_doc_approval_decide', {doctype: a.doctype, name: a.name, action, reason: why}, sid)).message;
  } catch (error: any) {
    throw withStatus(error.message, error.status ?? 0);
  }
}
