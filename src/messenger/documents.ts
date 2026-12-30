import {currentSession, erpCall} from './session';
import {withStatus} from './errors';
import {ERP_ORIGIN} from './config';
import type {Lang} from '../twoFactor';

// Document approval cards: a Sales Order, Quotation, Purchase Order or Vehicle Expense Request
// in its approvals group. The panel keeps the snapshot current from ERP. The face stays short;
// Items, Account, PDF and History (Details and Receipt for a vehicle) open in a sheet; a sales order or
// quotation has Receivable and Payments (looked up in ERP) instead of Account and History. Only the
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
  // 'Materials Service General Request Form': fleet's vehicle requests (GMR) on the vehicle card; other
  // GMRs, and credit note requests, are plain request cards (`request`) on today's ERP workflow.
  doctype:
    | 'Sales Order'
    | 'Quotation'
    | 'Purchase Order'
    | 'Vehicle Expense Request'
    | 'Materials Service General Request Form'
    | 'Credit Note Request - Sales Return'
    | 'Material Request'
    | 'DM Letters'
    | 'DM Official Memo'
    | 'Salary Change'
    | 'Leave Application'
    | 'Loan Application'
    | 'Training';
  name: string;
  state: string;
  // ERP's last change (Riyadh time): when a card's step started, if its history doesn't say.
  modified?: string | null;
  company?: string | null;
  date?: string | null;
  currency?: string | null;
  total: number;
  baseTotal?: number | null; // SAR, what the limits use, when the document is in USD, AED, ...
  netTotal?: number | null; // before VAT: what the card shows (orders, quotations, POs)
  baseNetTotal?: number | null;
  salesPerson?: string | null;
  partyName?: string | null;
  division?: string | null;
  paymentTerms?: string | null;
  schedule?: {due?: string | null}[];
  note?: string | null;
  // What the approvers wrote with their approval, and whether Approve offers a note (quotations).
  approverNote?: string | null;
  canNote?: boolean | null;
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
  // A DM - CSD quotation ERP approved by itself: the prices it passed on.
  autoApproved?: string | null;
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
  vehicle?: {
    plate: string;
    category?: string | null;
    details?: string | null;
    invoiceNo?: string | null;
    receipt?: string | null;
    // The vehicle's earlier requests, newest first, for the History popup.
    expenses?: {plate: string; rows: VehicleExpense[]} | null;
  } | null;
  request?: {
    type?: string | null;
    subject?: string | null;
    reference?: string | null;
    reasons?: string | null;
    details?: string | null;
    attachment?: string | null;
  } | null;
};
export type VehicleExpense = {name: string; date?: string | null; what: string; amount?: number | null; state?: string | null};
// Hold: today's workflow puts a plain card's document (a Material Request, a GMR) On-Hold, with a reason.
export type DocAction = 'Approve' | 'Hold' | 'Reject' | 'CEO Reject';
type RequestLabels = {type?: string; subject?: string; reasons?: string; reference?: string; noAmount?: boolean};
export type DocPopup = 'items' | 'account' | 'receivable' | 'pdf' | 'cost' | 'payments' | 'history' | 'details' | 'receipt' | 'expenses' | 'requests';
export const isDocumentApproval = (a: unknown): a is DocumentApproval =>
  !!a && typeof a === 'object' && (a as {kind?: unknown}).kind === 'document';

const T = {
  en: {
    titles: {'Sales Order': 'Sales order', Quotation: 'Quotation', 'Purchase Order': 'Purchase order', 'Vehicle Expense Request': 'Vehicle expense', 'Materials Service General Request Form': 'Vehicle request', 'Credit Note Request - Sales Return': 'Credit note request', 'Material Request': 'Material request', 'DM Letters': 'Letter', 'DM Official Memo': 'Official memo', 'Salary Change': 'Salary change', 'Leave Application': 'Leave request', 'Loan Application': 'Loan request', Training: 'Training certificate'} as Record<string, string>,
    // A letter, memo or salary change names its own rows.
    requestLabels: {
      'DM Letters': {type: 'Company', subject: 'Subject', reasons: 'Why', reference: 'Asked by', noAmount: true},
      'DM Official Memo': {type: 'Kind', subject: 'Subject', reasons: 'Category', reference: 'To', noAmount: true},
      'Salary Change': {type: 'Change', subject: 'Employee', reasons: 'Why', reference: 'Salary'},
      'Leave Application': {type: 'Leave', subject: 'Employee', reasons: 'Why', reference: 'Days', noAmount: true},
      'Loan Application': {type: 'Loan', subject: 'Employee', reasons: 'Why', reference: 'Repayment', noAmount: true},
      Training: {type: 'Kind', subject: 'Trainee', reasons: 'Trained', reference: 'Date', noAmount: true},
    } as Record<string, RequestLabels>,
    newSalary: 'New salary',
    attachment: 'Attachment',
    generalRequest: 'General request',
    states: {
      'Pending Check': 'Waiting for the check',
      'Pending Division Approval': 'Waiting for approval',
      'Pending CEO Approval': 'Waiting for the CEO',
      Approved: 'Approved',
      ApprovedCeo: 'Approved by the CEO',
      Rejected: 'Rejected',
      'Sent Back by CEO': 'Rejected by the CEO',
      'Pending First Approval': 'Waiting for the first approval',
      'Pending Final Approval': 'Waiting for the final approval',
      'Pending Approval by CEO': 'Waiting for the CEO',
      Pending: 'Waiting for approval',
      'Pending Review': 'Under review',
      'On-Hold': 'On hold',
      cancelled: 'Cancelled',
    } as Record<string, string>,
    customer: 'Customer', supplier: 'Supplier', vehicle: 'Vehicle', amount: 'Amount', date: 'Date',
    type: 'Type', request: 'Request', why: 'Why', forRef: 'For', lineCount: (n: number) => `${n} lines`,
    hold: 'Hold', holdPlaceholder: 'Why (the requester sees this)',
    total: 'Total', withVat: 'with VAT', salesPerson: 'Salesperson',
    earlier: (plate: string) => `${plate}: earlier expenses`, last12: (m: string) => `last 12 months ${m}`,
    noEarlier: (plate: string) => `No earlier expenses for ${plate}.`, noPlate: 'No plate found on this request, so no vehicle history.',
    compactHint: 'Before VAT. Unit kg = one piece; a set, its parts and the total show the full weight. /kg = amount ÷ full weight; a set counts with its parts.',
    thisRequest: 'This request', kg: 'Unit kg', costPerKg: 'Cost per kg', totalWeight: 'Total weight', autoLabel: 'Approved', autoText: 'Automatically, by the CSD price list.', autoWho: 'the CSD price list', perKgCol: '/kg', valuationCol: 'Valuation', netRateCol: 'Net rate', costCol: 'Cost', markupCol: 'Markup', profitCol: 'Profit', lastBuyCol: 'Last buy', weight: 'Weight', noWeights: 'No weights in ERP',
    weighed: (n: number, of: number) => `${n} of ${of} lines weighed`,
    terms: 'Terms', due: 'due', overdue: 'Overdue', checkedBy: 'Checked by', approvedBy: 'Approved by',
    ceo: 'CEO', rejectedBy: 'Rejected by', reason: 'Reason', reject: 'Reject',
    sentBackBy: 'Rejected by', now: 'Now', waitingAgain: (name: string) => `${name}, waiting for approval again`, replaces: 'Replaces',
    blocked: (why: string) => `Not possible any more: already ${why}`,
    popups: {items: 'Items', account: 'Account', receivable: 'Receivable', pdf: 'PDF', cost: 'Cost calculator', payments: 'Collection', history: 'History', details: 'Details', receipt: 'Receipt', expenses: 'Expenses', requests: 'Request history'} as Record<DocPopup, string>,
    openErp: 'Open in ERP',
    profitPctCol: 'Profit %', totalSelling: 'Total selling (before VAT)', totalCost: 'Total cost', totalProfit: 'Total profit',
    profitPctHint: 'Cost per kg = cost ÷ weight; a set counts with its parts, and items without a weight are left out. Profit % = total profit ÷ total selling price × 100.',
    ytd: (y: string) => `Year to date (${y})`, lastMonth: (m: string) => `Last month (${m})`, requests: (n: number) => `${n} request${n === 1 ? '' : 's'}`,
    vehicleHint: (plate: string) => `${plate}: submitted requests, without rejected ones and this one.`, noPlateShort: 'No plate found on this request.',
    noRequester: 'No requester on this card.', noEarlierRequests: (who: string) => `No earlier requests from ${who}.`,
    earlierRequests: (who: string, n: number) => `${who} · ${n} earlier request${n === 1 ? '' : 's'}`,
    share: 'Share', shareFailed: "Couldn't share the PDF.",
    noCustomer: 'No customer on this card.',
    outstandingFrom: (party: string, asOf: string) => `outstanding from ${party} · as of ${asOf}`,
    nothingOutstanding: 'Nothing outstanding.',
    days: (n: number) => `${n} days`,
    invoiced: 'invoiced',
    notAllocated: (type?: string | null) => `${type || 'Payment'} not allocated to an invoice`,
    arHint: "ERP's Accounts Receivable for this customer, ageing by posting date (days).",
    openReport: 'Open the report in ERP',
    paysIn: (n: number) => `Pays in ${n} days on average`,
    avgBasis: (n: number, since: string) => `From invoice date to payment, weighted by amount · ${n} invoice${n === 1 ? '' : 's'} paid since ${since}`,
    noAverage: 'No average yet',
    noAverageWhy: 'No invoice was paid in the last 12 months.',
    noPayments: 'No payments received from this customer yet.',
    forRefs: (refs: string[]) => (refs.length ? `for ${refs.join(', ')}` : 'not allocated to an invoice'),
    latest30: 'Showing the latest 30 payments; the rest are in ERP.',
    noQuotation: 'This sales order was not made from a quotation.',
    noCost: (quotations: string) => `No cost calculator for ${quotations}.`,
    costFor: (quotation: string, updated: string) => `for ${quotation} · updated ${updated}`,
    item: 'Item', qty: 'Qty', rate: 'Rate', net: 'Net', perKg: 'Per kg', noWeight: 'no weight',
    perKgHint: 'Amounts are before VAT. Per kg = amount ÷ weight. A set (unit SET) counts with the unpriced lines of its brand right after it, its parts; lines with a price but no weight are left out of per kg.',
    byBrand: 'By brand', brand: 'Brand', noBrand: 'No brand', setsTitle: 'Sets (each with its parts)', totals: 'Totals',
    perSet: 'per set', setsWithParts: 'Sets with their parts', accessories: 'Accessories and other lines', setsPlusAccessories: 'Sets + accessories',
    sets: (n: string, one: boolean) => `${n} set${one ? '' : 's'}`, partLines: (n: number) => `${n} part line${n === 1 ? '' : 's'}`,
    partOf: (n: number) => `part of set ${n}`, setWithParts: (n: number) => `set ${n} with its parts`, kgWithParts: (kg: string) => `${kg} kg with its parts`,
    leftOut: (n: number) => `${n} priced line${n === 1 ? '' : 's'} without weight left out`,
    rejectApprovedHint: 'It is cancelled, and a copy waits for approval again with your reason.',
    lines: (n: number) => `${n} line${n === 1 ? '' : 's'}`,
    beforeVat: 'before VAT', vat: 'VAT', list: 'list', discount: 'discount', amountLabel: 'Amount',
    delivery: 'Delivery', requiredBy: 'Required by', inStock: 'In stock', cost: 'Cost', profit: 'Profit',
    lastBuy: 'Last purchase rate', delivered: 'Delivered', received: 'Received', fromQuotation: 'Quotation',
    itemsFromSnapshot: "ERP didn't answer; these are the lines as the card was sent.",
    moreLines: (shown: number, all: number) => `Showing ${shown} of ${all} lines; the rest are in ERP.`,
    outstanding: 'Outstanding', lastPayment: 'Last payment', none: 'None', paymentHistory: 'Payment history in ERP',
    invoice: 'Invoice', requestedBy: 'Requested by', noAccount: 'No account to show.',
    approve: 'Approve', sendBack: 'Reject', cancel: 'Cancel', close: 'Close',
    reasonPlaceholder: 'Reason (required)', needReason: 'Write the reason first.',
    forward: 'Forward', note: 'Note', notePlaceholder: 'Note for the sales staff (optional)',
    confirm: (name: string) => `Approve ${name}?`, confirmBody: 'ERP records the approval under your name.',
    notDone: 'Not done', tryAgain: 'Try again.',
    pdfFailed: "The PDF didn't open. Try again.",
    // How long a card has waited ("Waiting 5h"), a decided card folded to one line, ready-made reasons.
    waitingFor: (age: string) => `Waiting ${age}`,
    units: {m: 'm', h: 'h', d: 'd'},
    tapToOpen: 'Tap to open the card',
    fold: 'Fold the card',
    quickReasons: 'Quick reasons',
    otherReason: 'Other…',
  },
  ar: {
    titles: {'Sales Order': 'أمر بيع', Quotation: 'عرض سعر', 'Purchase Order': 'أمر شراء', 'Vehicle Expense Request': 'مصروف مركبة', 'Materials Service General Request Form': 'طلب مركبة', 'Credit Note Request - Sales Return': 'طلب إشعار دائن', 'Material Request': 'طلب مواد', 'DM Letters': 'خطاب', 'DM Official Memo': 'تعميم رسمي', 'Salary Change': 'تعديل راتب', 'Leave Application': 'طلب إجازة', 'Loan Application': 'طلب سلفة', Training: 'شهادة تدريب'} as Record<string, string>,
    requestLabels: {
      'DM Letters': {type: 'الشركة', subject: 'الموضوع', reasons: 'السبب', reference: 'بطلب من', noAmount: true},
      'DM Official Memo': {type: 'النوع', subject: 'الموضوع', reasons: 'الفئة', reference: 'إلى', noAmount: true},
      'Salary Change': {type: 'التعديل', subject: 'الموظف', reasons: 'السبب', reference: 'الراتب'},
      'Leave Application': {type: 'الإجازة', subject: 'الموظف', reasons: 'السبب', reference: 'الأيام', noAmount: true},
      'Loan Application': {type: 'السلفة', subject: 'الموظف', reasons: 'السبب', reference: 'السداد', noAmount: true},
      Training: {type: 'النوع', subject: 'المتدرب', reasons: 'ما تم التدريب عليه', reference: 'التاريخ', noAmount: true},
    } as Record<string, RequestLabels>,
    newSalary: 'الراتب الجديد',
    attachment: 'المرفق',
    generalRequest: 'طلب عام',
    states: {
      'Pending Check': 'بانتظار التدقيق',
      'Pending Division Approval': 'بانتظار الموافقة',
      'Pending CEO Approval': 'بانتظار الرئيس التنفيذي',
      Approved: 'تمت الموافقة',
      ApprovedCeo: 'وافق الرئيس التنفيذي',
      Rejected: 'مرفوض',
      'Sent Back by CEO': 'رفضه الرئيس التنفيذي',
      'Pending First Approval': 'بانتظار الموافقة الأولى',
      'Pending Final Approval': 'بانتظار الموافقة النهائية',
      'Pending Approval by CEO': 'بانتظار الرئيس التنفيذي',
      Pending: 'بانتظار الموافقة',
      'Pending Review': 'قيد المراجعة',
      'On-Hold': 'معلّق',
      cancelled: 'ملغى',
    } as Record<string, string>,
    customer: 'العميل', supplier: 'المورد', vehicle: 'المركبة', amount: 'المبلغ', date: 'التاريخ',
    type: 'النوع', request: 'الطلب', why: 'السبب', forRef: 'المرجع', lineCount: (n: number) => `${n} بنود`,
    hold: 'تعليق', holdPlaceholder: 'السبب (يراه مقدم الطلب)',
    total: 'الإجمالي', withVat: 'شامل الضريبة', salesPerson: 'المندوب',
    earlier: (plate: string) => `${plate}: المصاريف السابقة`, last12: (m: string) => `آخر 12 شهراً ${m}`,
    noEarlier: (plate: string) => `لا مصاريف سابقة للمركبة ${plate}.`, noPlate: 'لا توجد لوحة في هذا الطلب، فلا سجل للمركبة.',
    compactHint: 'قبل الضريبة. كغ/قطعة = وزن القطعة الواحدة؛ والطقم وقطعه والإجمالي بالوزن الكامل. /كغ = المبلغ ÷ الوزن الكامل؛ الطقم يُحسب مع قطعه.',
    thisRequest: 'هذا الطلب', kg: 'كغ/قطعة', costPerKg: 'التكلفة للكيلو', totalWeight: 'إجمالي الوزن', autoLabel: 'تمت الموافقة', autoText: 'تلقائياً حسب قائمة أسعار CSD.', autoWho: 'قائمة أسعار CSD', perKgCol: '/كغ', valuationCol: 'التقييم', netRateCol: 'السعر الصافي', costCol: 'التكلفة', markupCol: 'الهامش', profitCol: 'الربح', lastBuyCol: 'آخر شراء', weight: 'الوزن', noWeights: 'لا أوزان في ERP',
    weighed: (n: number, of: number) => `${n} من ${of} بنود موزونة`,
    terms: 'الشروط', due: 'الاستحقاق', overdue: 'متأخر', checkedBy: 'دققه', approvedBy: 'وافق',
    ceo: 'الرئيس التنفيذي', rejectedBy: 'رفضه', reason: 'السبب', reject: 'الرفض',
    sentBackBy: 'رفضه', now: 'الآن', waitingAgain: (name: string) => `${name} بانتظار الموافقة مجدداً`, replaces: 'بدلاً من',
    blocked: (why: string) => `لم يعد ممكناً: تم ${why}`,
    popups: {items: 'البنود', account: 'الحساب', receivable: 'الذمم المدينة', pdf: 'PDF', cost: 'حاسبة التكلفة', payments: 'التحصيل', history: 'السجل', details: 'التفاصيل', receipt: 'الإيصال', expenses: 'المصاريف', requests: 'سجل الطلبات'} as Record<DocPopup, string>,
    openErp: 'فتح في ERP',
    profitPctCol: 'الربح %', totalSelling: 'إجمالي البيع (قبل الضريبة)', totalCost: 'إجمالي التكلفة', totalProfit: 'إجمالي الربح',
    profitPctHint: 'التكلفة للكيلو = التكلفة ÷ الوزن؛ الطقم يُحسب مع قطعه، والأصناف بلا وزن لا تُحسب. الربح % = إجمالي الربح ÷ إجمالي سعر البيع × 100.',
    ytd: (y: string) => `منذ بداية السنة (${y})`, lastMonth: (m: string) => `الشهر الماضي (${m})`, requests: (n: number) => `${n} طلب`,
    vehicleHint: (plate: string) => `${plate}: الطلبات المقدمة، دون المرفوضة وهذا الطلب.`, noPlateShort: 'لا توجد لوحة في هذا الطلب.',
    noRequester: 'لا يوجد مقدم طلب في هذه البطاقة.', noEarlierRequests: (who: string) => `لا طلبات سابقة من ${who}.`,
    earlierRequests: (who: string, n: number) => `${who} · ${n} طلب سابق`,
    share: 'مشاركة', shareFailed: 'تعذرت مشاركة الملف.',
    noCustomer: 'لا يوجد عميل في هذه البطاقة.',
    outstandingFrom: (party: string, asOf: string) => `مستحق على ${party} · حتى ${asOf}`,
    nothingOutstanding: 'لا يوجد مستحق.',
    days: (n: number) => `${n} يوم`,
    invoiced: 'المفوتر',
    notAllocated: (type?: string | null) => `${type || 'دفعة'} غير مخصصة لفاتورة`,
    arHint: 'تقرير الذمم المدينة في ERP لهذا العميل، الأعمار حسب تاريخ القيد (بالأيام).',
    openReport: 'فتح التقرير في ERP',
    paysIn: (n: number) => `يسدد خلال ${n} يوماً في المتوسط`,
    avgBasis: (n: number, since: string) => `من تاريخ الفاتورة إلى الدفع، مرجّح بالمبلغ · ${n} فاتورة مسددة منذ ${since}`,
    noAverage: 'لا يوجد متوسط بعد',
    noAverageWhy: 'لم تُسدَّد أي فاتورة خلال آخر 12 شهراً.',
    noPayments: 'لم تُستلم أي دفعات من هذا العميل بعد.',
    forRefs: (refs: string[]) => (refs.length ? `عن ${refs.join('، ')}` : 'غير مخصصة لفاتورة'),
    latest30: 'عرض آخر 30 دفعة؛ البقية في ERP.',
    noQuotation: 'أمر البيع هذا لم يُنشأ من عرض سعر.',
    noCost: (quotations: string) => `لا توجد حاسبة تكلفة لـ ${quotations}.`,
    costFor: (quotation: string, updated: string) => `لـ ${quotation} · حُدّثت ${updated}`,
    item: 'الصنف', qty: 'الكمية', rate: 'السعر', net: 'الصافي', perKg: 'للكيلو', noWeight: 'بلا وزن',
    perKgHint: 'المبالغ قبل الضريبة. للكيلو = المبلغ ÷ الوزن. الطقم (وحدة SET) يُحسب مع البنود غير المسعّرة من علامته التي تليه، وهي قطعه؛ البنود المسعّرة بلا وزن مستبعدة من سعر الكيلو.',
    byBrand: 'حسب العلامة', brand: 'العلامة', noBrand: 'بلا علامة', setsTitle: 'الأطقم (مع قطعها)', totals: 'الإجماليات',
    perSet: 'للطقم', setsWithParts: 'الأطقم مع قطعها', accessories: 'الملحقات والبنود الأخرى', setsPlusAccessories: 'الأطقم + الملحقات',
    sets: (n: string) => `${n} طقم`, partLines: (n: number) => `${n} بند قطع`,
    partOf: (n: number) => `من الطقم ${n}`, setWithParts: (n: number) => `الطقم ${n} مع قطعه`, kgWithParts: (kg: string) => `${kg} كغ مع قطعه`,
    leftOut: (n: number) => `${n} بند مسعّر بلا وزن مستبعد`,
    rejectApprovedHint: 'يُلغى المستند، وتنتظر نسخة منه الموافقة مجدداً مع السبب.',
    lines: (n: number) => `${n} بند`,
    beforeVat: 'قبل الضريبة', vat: 'الضريبة', list: 'القائمة', discount: 'خصم', amountLabel: 'المبلغ',
    delivery: 'التسليم', requiredBy: 'مطلوب بتاريخ', inStock: 'المخزون', cost: 'التكلفة', profit: 'الربح',
    lastBuy: 'آخر سعر شراء', delivered: 'المسلَّم', received: 'المستلَم', fromQuotation: 'عرض السعر',
    itemsFromSnapshot: 'لم يستجب ERP؛ هذه البنود كما أُرسلت البطاقة.',
    moreLines: (shown: number, all: number) => `عرض ${shown} من ${all} بنود؛ البقية في ERP.`,
    outstanding: 'المستحق', lastPayment: 'آخر دفعة', none: 'لا يوجد', paymentHistory: 'سجل الدفعات في ERP',
    invoice: 'الفاتورة', requestedBy: 'الطالب', noAccount: 'لا يوجد حساب لعرضه.',
    approve: 'موافقة', sendBack: 'رفض', cancel: 'إلغاء', close: 'إغلاق',
    reasonPlaceholder: 'السبب (مطلوب)', needReason: 'اكتب السبب أولاً.',
    forward: 'إعادة توجيه', note: 'ملاحظة', notePlaceholder: 'ملاحظة لموظفي المبيعات (اختياري)',
    confirm: (name: string) => `الموافقة على ${name}؟`, confirmBody: 'يسجّل ERP الموافقة باسمك.',
    notDone: 'لم يتم', tryAgain: 'حاول مرة أخرى.',
    pdfFailed: 'لم يُفتح ملف PDF. حاول مرة أخرى.',
    waitingFor: (age: string) => `ينتظر منذ ${age}`,
    units: {m: 'د', h: 'س', d: 'ي'},
    tapToOpen: 'اضغط لفتح البطاقة',
    fold: 'طي البطاقة',
    quickReasons: 'أسباب جاهزة',
    otherReason: 'سبب آخر…',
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
  const tone: 'ok' | 'no' | null = a.state === 'Approved' ? 'ok' : ['Rejected', 'Sent Back by CEO', 'cancelled'].includes(a.state) ? 'no' : null;
  return {label: t.states[key] || a.state, tone};
}

// A GMR is a vehicle request on the vehicle card, otherwise a general request.
export function docTitle(a: Pick<DocumentApproval, 'doctype' | 'vehicle'>, lang: Lang = 'en') {
  const t = T[lang];
  if (a.doctype === 'Materials Service General Request Form' && !a.vehicle) return t.generalRequest;
  return t.titles[a.doctype] || a.doctype;
}

const ACTIONS: DocAction[] = ['Approve', 'Hold', 'Reject', 'CEO Reject'];
// The buttons this person gets now: only what ERP named them for.
export const docActions = (a: DocumentApproval, user?: string | null): DocAction[] =>
  user ? ACTIONS.filter(action => (a.actors?.[action] || []).includes(user)) : [];

export const docPopups = (a: DocumentApproval): DocPopup[] =>
  a.vehicle
    ? (['details', 'receipt', 'expenses', 'history'] as DocPopup[]).filter(k => k !== 'receipt' || !!a.vehicle?.receipt)
    : a.request
      ? // a general request: the employee's earlier requests instead of its approval steps (those stay on the face)
        (['details', 'receipt', 'account', 'pdf', a.doctype === GENERAL_REQUEST ? 'requests' : 'history'] as DocPopup[]).filter(
          k => (k !== 'receipt' || !!a.request?.attachment) && (k !== 'account' || !!a.account),
        )
      : COST_DOCTYPES.includes(a.doctype)
      ? ['items', 'receivable', 'pdf', 'cost', 'payments'] // a customer's document: its receivable and payments
      : ['items', 'account', 'pdf', 'history'];

const GENERAL_REQUEST = 'Materials Service General Request Form';
type GmrRow = {name: string; date?: string | null; request_type?: string | null; description_req?: string | null; total_amount?: string | number | null; custom_approval_amount?: number | null; workflow_state?: string | null};
// A request's amount: the approval amount, else the number typed in its total.
const gmrAmount = (r: GmrRow) => Number(r.custom_approval_amount) || Number(String(r.total_amount ?? '').replace(/[^0-9.]/g, '')) || 0;
export const voidedRequest = (state?: string | null) => /reject|cancel/i.test(state || '');

// A vehicle card's Expenses: what the vehicle cost this year and last month (its submitted requests,
// rejected ones and this one left out), looked up in ERP when the popup opens.
export function vehicleMonths(today: string) {
  const [y, m] = today.split('-').map(Number);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {year: `${y}-01-01`, lastMonth: m === 1 ? `${y - 1}-12-01` : `${y}-${pad(m - 1)}-01`, thisMonth: `${y}-${pad(m)}-01`};
}
export type VehicleTotals = {plate: string; ytd: number; ytdCount: number; lastMonth: number; lastMonthCount: number; month: string; year: string; rows: VehicleExpense[]};
export function vehicleTotalsView(rows: GmrRow[], plate: string, today: string): VehicleTotals {
  const d = vehicleMonths(today);
  const kept = rows
    .filter(r => !voidedRequest(r.workflow_state))
    .map(r => ({name: r.name, date: String(r.date || '').slice(0, 10), what: r.description_req || '', amount: gmrAmount(r), state: r.workflow_state}));
  const add = (list: typeof kept) => list.reduce((n, r) => n + r.amount, 0);
  const ytd = kept.filter(r => r.date >= d.year);
  const last = kept.filter(r => r.date >= d.lastMonth && r.date < d.thisMonth);
  return {plate, ytd: add(ytd), ytdCount: ytd.length, lastMonth: add(last), lastMonthCount: last.length, month: d.lastMonth, year: d.year.slice(0, 4), rows: ytd};
}
export async function vehicleTotals(a: DocumentApproval, today = docToday()): Promise<VehicleTotals | null> {
  const plate = a.vehicle?.expenses?.plate || a.vehicle?.plate;
  if (!plate) return null;
  const d = vehicleMonths(today);
  const rows =
    ((
      await erpCall(
        'frappe.client.get_list',
        {
          doctype: GENERAL_REQUEST,
          filters: [['description_req', 'like', `${plate} %`], ['docstatus', '=', 1], ['date', '>=', d.lastMonth < d.year ? d.lastMonth : d.year], ['name', '!=', a.name]],
          fields: ['name', 'date', 'description_req', 'total_amount', 'custom_approval_amount', 'workflow_state'],
          order_by: 'date desc',
          limit_page_length: 500,
        },
        sessionSid(),
      )
    ).message as GmrRow[] | undefined) || [];
  return vehicleTotalsView(rows, plate, today);
}
// A general request's Request history: the same employee's earlier general requests, newest first.
export type EarlierRequest = {name: string; date: string; type: string; what: string; amount: number; state: string};
export async function requesterHistory(a: DocumentApproval): Promise<EarlierRequest[] | null> {
  const user = a.owner?.user;
  if (!user) return null;
  const rows =
    ((
      await erpCall(
        'frappe.client.get_list',
        {
          doctype: GENERAL_REQUEST,
          filters: [['owner', '=', user], ['name', '!=', a.name], ['docstatus', '<', 2]],
          fields: ['name', 'date', 'request_type', 'description_req', 'total_amount', 'custom_approval_amount', 'workflow_state'],
          order_by: 'date desc, creation desc',
          limit_page_length: 30,
        },
        sessionSid(),
      )
    ).message as GmrRow[] | undefined) || [];
  return rows.map(r => ({name: r.name, date: String(r.date || '').slice(0, 10), type: r.request_type || '', what: r.description_req || '', amount: gmrAmount(r), state: r.workflow_state || ''}));
}

// A Sales Order's or Quotation's Quotation Cost Calculator (QCC-…), looked up in ERP when the popup opens,
// with the Messenger ERP session (so ERP applies the viewer's permissions, and one made after the card was
// sent shows too). A Sales Order finds its quotation(s) on its item rows; a quotation can have several.
const COST_DOCTYPES: DocumentApproval['doctype'][] = ['Sales Order', 'Quotation'];
export type CostSheet = {name: string; quotation_name: string; modified?: string | null};
export type CostRow = {name: string; code: string; qty: number; rate: number; amount: number; valuation: number; cost: number; profit: number; markup: number | null; kg?: number | null; costPerKg?: number | null};
export type CostTotals = {kg?: number | null; costPerKg?: number | null};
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
  if (!quotations.length) return {quotations, sheets: [] as CostSheet[], rows: [] as CostRow[], totals: {} as CostTotals};
  // An amended quotation (Q-…-1) keeps the calculator made for the one it replaced.
  let look = quotations;
  for (let i = 0; i < 3 && look.length; i++) {
    const prev = (
      await erpCall(
        'frappe.client.get_list',
        {doctype: 'Quotation', filters: [['name', 'in', look], ['amended_from', 'is', 'set']], fields: ['amended_from'], limit_page_length: 20},
        sid,
      )
    ).message as {amended_from?: string | null}[] | undefined;
    look = (prev || []).map(r => r.amended_from).filter((q): q is string => !!q && !quotations.includes(q));
    quotations = [...quotations, ...look];
  }
  // ERP returns the newest calculator with its costing table, and makes one (as its QCC form does)
  // when the quotation has none: durar_cost_calculator.
  const found = (await erpCall('durar_cost_calculator', {quotations: JSON.stringify(quotations)}, sid)).message as
    | {sheets?: CostSheet[]; rows?: CostRow[]; totals?: CostTotals}
    | undefined;
  return {quotations, sheets: found?.sheets || [], rows: found?.rows || [], totals: found?.totals || {}};
}
// A document's page in ERP: the desk route is the DocType in lower case with dashes.
export const erpDocUrl = (doctype: string, name: string) =>
  `${ERP_ORIGIN}/app/${doctype.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}/${encodeURIComponent(name)}`;
export const costSheetUrl = (name: string) => `${ERP_ORIGIN}/app/quotation-cost-calculator/${encodeURIComponent(name)}`;

// A sales order's or quotation's customer, looked up in ERP when the popup opens, with the Messenger ERP
// session (the viewer's own permissions; Accounts User), as the web Messenger's card does:
// - Receivable: ERP's Accounts Receivable report for this customer only (company, today, ageing by posting date
//   in 30/60/90/120 days). In the ERP desk it is a background report to generate first; for one customer it
//   takes about a second, so it runs directly.
// - Payments: the customer's received Payment Entries, newest first, and how many days after the invoice they
//   pay on average: invoice date to payment, weighted by the amount paid, over the last 12 months.
export const AGEING = ['0-30', '31-60', '61-90', '91-120', '121+'];
export const docToday = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const yearBefore = (iso: string) => `${Number(iso.slice(0, 4)) - 1}${iso.slice(4, 10)}`;
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / 864e5);
export const customerOf = (a: Pick<DocumentApproval, 'account'>) => (a.account?.partyType === 'Customer' && a.account.party) || '';
const receivableFilters = (a: DocumentApproval, today: string) => ({
  company: a.company,
  report_date: today,
  party_type: 'Customer',
  party: [customerOf(a)],
  ageing_based_on: 'Posting Date',
  range1: 30,
  range2: 60,
  range3: 90,
  range4: 120,
});
const n0 = (v: unknown) => Number(v) || 0;
function sessionSid() {
  const sid = currentSession()?.sid;
  if (!sid) throw new Error('Sign in to Messenger.');
  return sid;
}

export type ReceivableRow = {type?: string | null; name: string; date?: string | null; due?: string | null; invoiced: number; outstanding: number; age: number};
export type Receivable = {today: string; currency: string; total: number; buckets: number[]; rows: ReceivableRow[]};
export async function docReceivable(a: DocumentApproval, today = docToday()): Promise<Receivable | null> {
  if (!customerOf(a)) return null;
  const r = await erpCall(
    'frappe.desk.query_report.run',
    {report_name: 'Accounts Receivable', filters: receivableFilters(a, today), ignore_prepared_report: 1},
    sessionSid(),
  );
  return receivableView((r.message as {result?: unknown[]} | undefined)?.result || [], today);
}
// The report's rows (its last row, the total, is a plain list) → total, the five ageing columns, the entries (oldest first).
export function receivableView(result: unknown[], today: string): Receivable {
  const rows = result.filter((r): r is Record<string, any> => !!r && typeof r === 'object' && !Array.isArray(r) && !!(r as any).voucher_no);
  return {
    today,
    currency: rows.find(r => r.currency)?.currency || 'SAR',
    total: rows.reduce((s, r) => s + n0(r.outstanding), 0),
    buckets: [1, 2, 3, 4, 5].map(i => rows.reduce((s, r) => s + n0(r[`range${i}`]), 0)),
    rows: rows
      .map(r => ({type: r.voucher_type, name: r.voucher_no, date: r.posting_date, due: r.due_date, invoiced: n0(r.invoiced), outstanding: n0(r.outstanding), age: n0(r.age)}))
      .sort((x, y) => y.age - x.age),
  };
}
export const receivableUrl = (a: DocumentApproval, today: string) => {
  const f = receivableFilters(a, today);
  const q = Object.entries({...f, party: customerOf(a)})
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join('&');
  return `${ERP_ORIGIN}/app/query-report/Accounts%20Receivable?${q}`;
};

export type Payment = {name: string; date?: string | null; amount: number; mode: string; refs: string[]};
export type Payments = {avgDays: number | null; invoices: number; since: string; payments: Payment[]; more: boolean};
type PaymentRow = {name: string; posting_date?: string | null; paid_amount?: number | null; mode_of_payment?: string | null; ref_doctype?: string | null; ref_name?: string | null; allocated?: number | null};
export async function docPayments(a: DocumentApproval, today = docToday()): Promise<Payments | null> {
  const party = customerOf(a);
  if (!party) return null;
  const sid = sessionSid();
  const filters: unknown[][] = [['party_type', '=', 'Customer'], ['party', '=', party], ['docstatus', '=', 1], ['payment_type', '=', 'Receive']];
  if (a.company) filters.push(['company', '=', a.company]);
  const rows =
    ((
      await erpCall(
        'frappe.client.get_list',
        {
          doctype: 'Payment Entry',
          filters,
          fields: [
            'name',
            'posting_date',
            'paid_amount',
            'mode_of_payment',
            '`tabPayment Entry Reference`.reference_doctype as ref_doctype',
            '`tabPayment Entry Reference`.reference_name as ref_name',
            '`tabPayment Entry Reference`.allocated_amount as allocated',
          ],
          order_by: 'posting_date desc',
          limit_page_length: 500,
        },
        sid,
      )
    ).message as PaymentRow[] | undefined) || [];
  const since = yearBefore(today);
  const names = [...new Set(rows.filter(r => r.ref_doctype === 'Sales Invoice' && r.ref_name && String(r.posting_date) >= since).map(r => r.ref_name as string))];
  const invoices = names.length
    ? ((
        await erpCall(
          'frappe.client.get_list',
          {doctype: 'Sales Invoice', filters: [['name', 'in', names]], fields: ['name', 'posting_date'], limit_page_length: 0},
          sid,
        )
      ).message as {name: string; posting_date: string}[] | undefined) || []
    : [];
  return paymentView(rows, invoices, today);
}
// One entry per payment (ERP gives a row per invoice it paid), and the average days from invoice to payment.
export function paymentView(rows: PaymentRow[], invoices: {name: string; posting_date: string}[], today: string): Payments {
  const posted = new Map(invoices.map(i => [i.name, i.posting_date]));
  const since = yearBefore(today);
  const payments: Payment[] = [];
  const byName = new Map<string, Payment>();
  const paid = new Set<string>();
  let days = 0;
  let weight = 0;
  for (const r of rows) {
    let p = byName.get(r.name);
    if (!p) {
      p = {name: r.name, date: r.posting_date, amount: n0(r.paid_amount), mode: r.mode_of_payment || '', refs: []};
      byName.set(r.name, p);
      payments.push(p);
    }
    if (r.ref_name && !p.refs.includes(r.ref_name)) p.refs.push(r.ref_name);
    const invoiced = r.ref_doctype === 'Sales Invoice' && r.ref_name ? posted.get(r.ref_name) : undefined;
    if (invoiced && String(r.posting_date) >= since && n0(r.allocated) > 0) {
      days += Math.max(0, daysBetween(invoiced, String(r.posting_date))) * n0(r.allocated);
      weight += n0(r.allocated);
      paid.add(r.ref_name as string);
    }
  }
  return {avgDays: weight ? Math.round(days / weight) : null, invoices: paid.size, since, payments: payments.slice(0, 30), more: payments.length > 30};
}

// Items: every line as ERP's item table has it, looked up when the popup opens with the Messenger ERP
// session (all lines and today's values; ERP leaves out what the viewer may not see). The card's own
// snapshot (code, qty, weight, rate, net) is only the fallback when ERP doesn't answer.
export type ItemLine = {
  code: string;
  name: string;
  brand: string;
  isSet: boolean; // unit SET: a Korean frame set, an aluminium tower

  description: string;
  date: string | null; // a sales order's delivery date, a purchase order's required-by date
  qty: number;
  uom: string;
  stockQty: number | null; // only when the line's unit is not the stock unit
  stockUom: string;
  listRate: number | null; // only when it differs from the rate
  discount: number | null; // %
  rate: number;
  amount: number; // before VAT, after discount
  vatRate: number | null;
  vat: number | null;
  total: number | null; // with VAT
  kg: number | null;
  perKg: number | null;
  warehouse: string;
  inStock: number | null;
  cost: number | null; // valuation rate
  profit: number | null;
  margin: number | null; // % of the amount before VAT
  lastBuy: number | null; // a purchase order's last purchase rate
  done: number | null; // delivered (sales order) or received (purchase order)
  quotation: string;
};
// Amount, weight and per kg of a group of lines. Per kg leaves out priced lines with no weight
// (counted in `unweighed`) instead of reading too high.
export type ItemTotals = {amount: number; kg: number | null; perKg: number | null; unweighed: number};
export type BrandRow = ItemTotals & {brand: string; lines: number; sets: number};
export type SetRow = ItemTotals & {name: string; brand: string; qty: number; uom: string; parts: number; kgPerSet: number | null; pricePerSet: number | null};
export type Items = {
  lines: ItemLine[];
  amount: number;
  vat: number;
  total: number;
  kg: number | null;
  weighed: number;
  profit: number | null;
  margin: number | null;
  brands: BrandRow[];
  sets: SetRow[];
  totals: {sets: ItemTotals; accessories: ItemTotals | null; all: ItemTotals} | null; // only when there is a set
  setOf: (number | null)[]; // each line's set (index in sets), if any
};
type Row = Record<string, unknown>;
const n = (v: unknown) => (typeof v === 'number' && isFinite(v) ? v : Number(v) || 0);
const s = (v: unknown) => (v == null ? '' : String(v));
const plain = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const round = (v: number, places = 2) => Math.round(v * 10 ** places) / 10 ** places;
// The line's weight in kg, from its total weight and weight unit (as the panel's snapshot does).
export function kilograms(weight: unknown, unit: unknown) {
  const w = n(weight);
  if (w <= 0) return null;
  const u = s(unit).trim().toLowerCase();
  if (['', 'kg', 'kgs', 'kilogram', 'kilograms'].includes(u)) return w;
  if (['ton', 'tons', 'tonne', 'tonnes', 'mt'].includes(u)) return w * 1000;
  if (['g', 'gm', 'gram', 'grams'].includes(u)) return w / 1000;
  return null;
}
// The Kg column: one piece's weight; a set and its parts keep the line's full weight.
export const lineKg = (l: {kg?: number | null; qty: number}, inSet: boolean) =>
  l.kg == null ? null : inSet || !(l.qty > 0) ? l.kg : round(l.kg / l.qty);
export function itemLine(row: Row, doctype: DocumentApproval['doctype']): ItemLine {
  const amount = n(row.net_amount) || n(row.amount);
  const kg = kilograms(row.total_weight, row.weight_uom);
  const cost = n(row.valuation_rate) > 0 ? n(row.valuation_rate) : null;
  const profit = cost != null && row.gross_profit != null ? n(row.gross_profit) : null;
  const name = s(row.item_name) || s(row.item_code);
  const description = plain(s(row.description));
  const list = n(row.price_list_rate);
  const stockUom = s(row.stock_uom);
  return {
    code: s(row.item_code),
    name,
    brand: s(row.brand),
    isSet: [s(row.uom), s(row.stock_uom)].some(u => u.trim().toUpperCase() === 'SET'),
    description: description && description !== name ? description : '',
    date: s(doctype === 'Purchase Order' ? row.schedule_date : doctype === 'Sales Order' ? row.delivery_date : '') || null,
    qty: n(row.qty),
    uom: s(row.uom),
    stockQty: stockUom && stockUom !== s(row.uom) ? n(row.stock_qty) : null,
    stockUom,
    listRate: list > 0 && round(list) !== round(n(row.rate)) ? list : null,
    discount: n(row.discount_percentage) > 0 ? n(row.discount_percentage) : null,
    rate: n(row.rate),
    amount,
    vatRate: row.tax_rate != null ? n(row.tax_rate) : null,
    vat: row.tax_amount != null ? n(row.tax_amount) : null,
    total: row.total_amount != null && n(row.total_amount) > 0 ? n(row.total_amount) : null,
    kg,
    perKg: kg && amount ? round(amount / kg, 3) : null, // an unpriced part: its weight counts in its set
    warehouse: s(row.warehouse),
    inStock: row.actual_qty != null && s(row.warehouse) ? n(row.actual_qty) : null,
    cost,
    profit,
    margin: profit != null && amount ? round((profit / amount) * 100, 1) : null,
    lastBuy: doctype === 'Purchase Order' && n(row.last_purchase_rate) > 0 ? n(row.last_purchase_rate) : null,
    done: doctype === 'Sales Order' && n(row.delivered_qty) > 0 ? n(row.delivered_qty) : doctype === 'Purchase Order' && n(row.received_qty) > 0 ? n(row.received_qty) : null,
    quotation: doctype === 'Sales Order' ? s(row.prevdoc_docname) : '',
  };
}
// A set and the unpriced lines of the same brand right after it, its parts: ERP prices an aluminium
// tower on the set line and weighs its parts. A line counts as weighed when it has a weight, or
// belongs to a set that has one.
function itemTotals(members: ItemLine[], weighed: (l: ItemLine) => boolean): ItemTotals {
  const amount = round(members.reduce((t, l) => t + l.amount, 0));
  const kg = round(members.reduce((t, l) => t + (l.kg ?? 0), 0));
  const counted = round(members.reduce((t, l) => t + (weighed(l) ? l.amount : 0), 0));
  const unweighed = members.filter(l => l.amount > 0 && !weighed(l)).length;
  return {amount, kg: kg > 0 ? kg : null, perKg: kg > 0 && counted > 0 ? round(counted / kg, 3) : null, unweighed};
}
export function itemGroups(lines: ItemLine[]): Pick<Items, 'brands' | 'sets' | 'totals' | 'setOf'> {
  type Open = {name: string; brand: string; qty: number; uom: string; members: ItemLine[]};
  const sets: Open[] = [];
  let open: Open | null = null;
  const setOf = lines.map(l => {
    if (l.isSet) {
      open = {name: l.name, brand: l.brand, qty: l.qty, uom: l.uom, members: [l]};
      sets.push(open);
      return open;
    }
    if (open && !l.amount && l.brand === open.brand) {
      open.members.push(l);
      return open;
    }
    open = null;
    return null;
  });
  const setKg = new Map(sets.map(x => [x, x.members.reduce((t, l) => t + (l.kg ?? 0), 0)]));
  const weighedLine = new Map(lines.map((l, i) => [l, setOf[i] ? (setKg.get(setOf[i] as Open) ?? 0) > 0 : l.kg != null]));
  const weighed = (l: ItemLine) => weighedLine.get(l) === true;
  const byBrand = new Map<string, ItemLine[]>();
  lines.forEach(l => byBrand.set(l.brand, [...(byBrand.get(l.brand) || []), l]));
  const brands = [...byBrand]
    .map(([brand, members]) => ({brand, lines: members.length, sets: round(members.filter(l => l.isSet).reduce((t, l) => t + l.qty, 0)), ...itemTotals(members, weighed)}))
    .sort((x, y) => y.amount - x.amount);
  const setRows = sets.map(x => {
    const totals = itemTotals(x.members, weighed);
    return {
      name: x.name,
      brand: x.brand,
      qty: x.qty,
      uom: x.uom,
      parts: x.members.length - 1,
      ...totals,
      kgPerSet: totals.kg != null && x.qty ? round(totals.kg / x.qty, 3) : null,
      pricePerSet: x.qty ? round(totals.amount / x.qty) : null,
    };
  });
  const inSet = lines.filter((_, i) => setOf[i]);
  const rest = lines.filter((_, i) => !setOf[i]);
  return {
    brands,
    sets: setRows,
    totals: sets.length ? {sets: itemTotals(inSet, weighed), accessories: rest.length ? itemTotals(rest, weighed) : null, all: itemTotals(lines, weighed)} : null,
    setOf: setOf.map(x => (x ? sets.indexOf(x) : null)),
  };
}
export function itemsView(rows: Row[], doctype: DocumentApproval['doctype']): Items {
  const lines = rows.map(r => itemLine(r, doctype));
  const sum = (f: (l: ItemLine) => number | null) => round(lines.reduce((t, l) => t + (f(l) ?? 0), 0));
  const weighed = lines.filter(l => l.kg != null);
  const costed = lines.filter(l => l.profit != null);
  const amount = sum(l => l.amount);
  const profit = costed.length ? sum(l => l.profit) : null;
  const costedAmount = round(costed.reduce((t, l) => t + l.amount, 0));
  return {
    lines,
    amount,
    vat: sum(l => l.vat),
    total: sum(l => l.total ?? l.amount + (l.vat ?? 0)),
    kg: weighed.length ? sum(l => l.kg) : null,
    weighed: weighed.length,
    profit,
    margin: profit != null && costedAmount ? round((profit / costedAmount) * 100, 1) : null,
    ...itemGroups(lines),
  };
}
export async function docItems(a: Pick<DocumentApproval, 'doctype' | 'name'>): Promise<Items> {
  const sid = currentSession()?.sid;
  if (!sid) throw new Error('Sign in to Messenger.');
  const doc = (await erpCall('frappe.client.get', {doctype: a.doctype, name: a.name}, sid)).message as {items?: Row[]} | undefined;
  return itemsView(doc?.items || [], a.doctype as DocumentApproval['doctype']);
}

// The card's face: what the CEO needs at a glance. [label, value, red?]
export function docFace(a: DocumentApproval, lang: Lang = 'en'): [string, string, boolean?][] {
  const t = T[lang];
  const rows: [string, string, boolean?][] = [];
  if (a.vehicle) {
    rows.push([t.vehicle, [a.vehicle.plate, a.vehicle.category].filter(Boolean).join(' · ')]);
    rows.push([t.amount, money(a.total, a.currency)]);
    if (a.date) rows.push([t.date, day(a.date)]);
  } else if (a.request) {
    // A plain request card: a GMR on today's steps, a credit note request, or a Material Request (no prices).
    const r = a.request;
    const L: RequestLabels = t.requestLabels[a.doctype] || {};
    if (r.type) rows.push([L.type || t.type, r.type]);
    if (a.partyName) rows.push([t.customer, a.partyName]);
    if (r.subject) rows.push([L.subject || t.request, r.subject]);
    if (a.doctype === 'Salary Change') rows.push([t.newSalary, money(a.total, a.currency)]);
    else if (a.doctype === 'Material Request') {
      if (a.lineCount) rows.push([t.popups.items, t.lineCount(a.lineCount)]);
    } else if (!L.noAmount) rows.push([t.amount, money(a.total, a.currency)]);
    if (r.reasons) rows.push([L.reasons || t.why, r.reasons]);
    if (r.reference) rows.push([L.reference || t.forRef, r.reference]);
    if ((a.account?.overdue ?? 0) > 0) rows.push([t.overdue, money(a.account!.overdue, a.currency), true]);
  } else {
    rows.push([a.doctype === 'Purchase Order' ? t.supplier : t.customer, [a.partyName, a.division].filter(Boolean).join(' · ')]);
    if (a.salesPerson) rows.push([t.salesPerson, a.salesPerson]);
    // Before VAT (the CEO decides on the net amount); an older card without it shows its total.
    const net = (a.netTotal ?? 0) > 0 ? a.netTotal! : a.total;
    const baseNet = (a.baseNetTotal ?? 0) > 0 ? a.baseNetTotal : a.baseTotal;
    const sar = a.currency && a.currency !== 'SAR' && baseNet != null ? ` · ≈ ${money(baseNet, 'SAR')}` : '';
    rows.push([t.total, `${money(net, a.currency)} ${t.beforeVat}${sar}`]);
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
  if (a.autoApproved) rows.push([t.autoLabel, `${t.autoText} ${a.autoApproved}`]);
  if (ap.division) rows.push([t.approvedBy, `${ap.division.name} · ${when(ap.divisionOn)}`]);
  if (ap.ceo) rows.push([t.ceo, `${ap.ceo.name} · ${when(ap.ceoOn)}`]);
  if (ap.rejected) rows.push([t.rejectedBy, `${ap.rejected.name} · ${when(ap.rejectedOn)}`]);
  if (ap.sentBack) rows.push([t.sentBackBy, `${ap.sentBack.name} · ${when(ap.sentBackOn)}`]);
  if (a.approverNote) rows.push([t.note, a.approverNote]);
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

// ---- waiting and decided cards ----
// The steps a card waits at (the panel's lib/approvals/cards.ts WAITING): it shows how long it has waited.
// Once decided (approved, rejected, sent back, cancelled) it folds to one line in the chat; a tap opens it.
// Anything else (On hold, Under review, Ready for Approval) stays open as it is.
export const WAITING_STATES = [
  'Pending Check', 'Pending Division Approval', 'Pending CEO Approval', 'Pending First Approval',
  'Pending Final Approval', 'Pending Approval by CEO', 'Pending', 'Pending Approval',
];
export const DECIDED_STATES = ['Approved', 'Rejected', 'Sent Back by CEO', 'cancelled', 'Cancelled'];
export const docWaiting = (a: Pick<DocumentApproval, 'state'>) => WAITING_STATES.includes(a.state);
export const docDecided = (a: Pick<DocumentApproval, 'state'>) => DECIDED_STATES.includes(a.state);

// ERP's datetimes are Riyadh wall-clock time with no zone ("2026-12-17 10:05:33.123456"; Riyadh is UTC+3 all year).
export function erpDate(value?: string | null): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(value || '');
  if (!m) return null;
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) - 3 * 3_600_000;
  return Number.isFinite(ms) ? new Date(ms) : null;
}
// When the document reached the step it waits at (as the panel's lib/approvals/waiting.ts): the latest
// entry of its history when that is the move to this step or the CEO's send back; a document never moved
// since "Created" waits since then; otherwise its last change in ERP; else when the card was posted.
export function docWaitingSince(
  a: Pick<DocumentApproval, 'state' | 'history'> & {modified?: string | null},
  posted?: string | null,
  now = new Date(),
): Date | null {
  const history = a.history || [];
  const last = history[history.length - 1];
  let since: Date | null = null;
  if (last && (last.state === a.state || last.state === 'Sent Back by CEO' || history.length === 1)) since = erpDate(last.at);
  if (!since) since = erpDate(a.modified);
  if (!since && posted) {
    const t = Date.parse(posted);
    since = Number.isFinite(t) ? new Date(t) : null;
  }
  if (!since) return null;
  return since.getTime() > now.getTime() ? now : since;
}
// "45m", "5h", "1d 3h" (Arabic: "5 س").
export function waitedText(ms: number, lang: Lang = 'en') {
  const u = T[lang].units;
  const unit = (n: number, x: string) => (lang === 'ar' ? `${n} ${x}` : `${n}${x}`);
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return unit(minutes, u.m);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return unit(hours, u.h);
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${unit(days, u.d)} ${unit(hours % 24, u.h)}` : unit(days, u.d);
}
// How urgent the wait looks: over 4 hours (a reminder has gone), over a day.
export const waitTone = (ms: number): 'fresh' | 'late' | 'old' => (ms >= 24 * 3_600_000 ? 'old' : ms >= 4 * 3_600_000 ? 'late' : 'fresh');

// Who decided, and when, for the folded line.
export function docDecision(a: DocumentApproval, lang: Lang = 'en'): {who: string; at: string} | null {
  const ap = a.approvals || {};
  const pick = (p?: {name: string} | null, at?: string | null) => (p ? {who: p.name, at: when(at)} : null);
  const found =
    a.state === 'Approved'
      ? pick(ap.ceo, ap.ceoOn) || pick(ap.division, ap.divisionOn) || pick(ap.checked, ap.checkedOn)
      : a.state === 'Rejected'
      ? pick(ap.rejected, ap.rejectedOn)
      : a.state === 'Sent Back by CEO'
      ? pick(ap.sentBack, ap.sentBackOn)
      : null;
  if (found) return found;
  const last = (a.history || [])[(a.history || []).length - 1];
  if (a.state === 'Approved' && a.autoApproved) return {who: T[lang].autoWho, at: when(last?.at)};
  return last?.by?.name ? {who: last.by.name, at: when(last.at)} : null;
}
// The folded card's second line: party (or plate, or request) · amount · who · when.
export function docFoldLine(a: DocumentApproval, lang: Lang = 'en') {
  const t = T[lang];
  const party = a.vehicle
    ? a.vehicle.plate
    : a.partyName || [a.request?.type, a.request?.subject].filter(Boolean).join(' · ');
  const quiet = !!t.requestLabels[a.doctype]?.noAmount || a.doctype === 'Material Request' || a.doctype === 'Salary Change';
  const net = (a.netTotal ?? 0) > 0 ? a.netTotal! : a.total;
  const amount = !quiet && net ? money(net, a.currency) : '';
  const decision = docDecision(a, lang);
  return [party, amount, decision && [decision.who, decision.at].filter(Boolean).join(' · ')].filter(Boolean).join(' · ');
}
