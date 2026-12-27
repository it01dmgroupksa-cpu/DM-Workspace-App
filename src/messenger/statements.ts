import {currentSession, erpCall} from './session';
import {ERP_ORIGIN} from './config';
import {t} from './i18n';

// The Statements bot (panel: lib/messenger/statements.ts, flag messenger.statements): New statement and My requests, and
// for the reviewer a card per request. Everything talks to ERP's soa_api as the signed-in person: ERP lists only the
// customers they may see, keeps the daily limit, and decides who may review.
export type StatementsConfig = {conversationId: string};
export type StatementCustomer = {customer: string; customer_name: string};
export type StatementForm = {
  today: string;
  daily_limit: number; // 0: no limit
  used_today_by_type?: Record<string, number>;
  doc_types: string[];
  customers: StatementCustomer[];
};
export type StatementRow = {
  name: string;
  customer: string;
  customer_name?: string | null;
  document_type: string;
  from_date: string;
  to_date: string;
  creation: string;
  status: string;
  review_note?: string | null;
};
type Person = {user: string; name: string};
export type StatementCardData = {
  doctype: 'SOA Request';
  name: string;
  state: 'Needs Review' | 'Failed' | 'Approved' | 'Sent' | 'Rejected';
  documentType: string;
  customer: string;
  customerName: string;
  fromDate: string;
  toDate: string;
  note: string;
  requester: Person;
  matched: boolean | null;
  statement: number;
  receivables: number;
  difference: number;
  error: string;
  decidedBy: Person | null;
  decidedOn: string;
  reason: string;
};
export const LEDGER = 'Customer Ledger';

export const isStatementCard = (a: unknown): a is StatementCardData =>
  !!a && typeof a === 'object' && (a as any).doctype === 'SOA Request' && !!(a as any).requester;

export function readStatements(raw: any): StatementsConfig | null {
  return raw && typeof raw.conversationId === 'string' && raw.conversationId ? {conversationId: raw.conversationId} : null;
}
export const newStatementId = () => `soa${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

// ERP builds the PDF inside these calls, which takes longer than an ordinary one.
async function ask(args: Record<string, unknown>, timeout = 90_000) {
  const sid = currentSession()?.sid;
  if (!sid) throw new Error(t('sign.in.to.messenger'));
  return (await erpCall('soa_api', args, sid, timeout)).message;
}
export const statementForm = (): Promise<StatementForm> => ask({action: 'bootstrap'});
export const myStatements = async (): Promise<StatementRow[]> => (await ask({action: 'list', scope: 'mine', limit: 50})).requests || [];
// The same clientId again (a retry after a dropped connection) answers with the same request, never a second one.
export const sendStatement = (r: {clientId: string; customer: string; type: string; from: string; to: string; note: string}): Promise<StatementRow> =>
  ask({
    action: 'create',
    client_id: r.clientId,
    customer: r.customer,
    document_type: r.type,
    to_date: r.to,
    ...(r.type === LEDGER ? {from_date: r.from} : {}),
    note: r.note.trim(),
  });

export async function reviewStatement(name: string, op: 'approve' | 'reject' | 'recheck', note = ''): Promise<{status: string; error?: string}> {
  const r = (await ask({action: 'review', name, op, note: note.trim().slice(0, 500)})) || {};
  // ERP answers without an error when it could not build the PDF: nothing was approved then.
  if (op === 'approve' && r.status !== 'Approved' && r.status !== 'Sent') throw new Error(r.error || t('soa.approve.failed'));
  return r;
}
// Builds the PDF when there is none yet; ERP serves it only to the people who may review.
export async function statementPdfUrl(name: string): Promise<string> {
  const file = (await ask({action: 'manager_preview', name}))?.files?.[0]?.file_url;
  if (!file) throw new Error(t('soa.pdf.none'));
  const q = [['action', 'manager_file'], ['name', name], ['file', file], ['sid', currentSession()?.sid || '']];
  return `${ERP_ORIGIN}/api/method/soa_api?${q.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
}

export function findCustomers(all: StatementCustomer[], q: string) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return words.length ? all.filter(c => words.every(w => `${c.customer_name} ${c.customer}`.toLowerCase().includes(w))) : [];
}
export const statementsLeft = (f: StatementForm, type: string) =>
  f.daily_limit ? Math.max(0, f.daily_limit - (f.used_today_by_type?.[type] || 0)) : null;

export const docName = (type: string) =>
  type === 'Outstanding SOA' ? t('soa.doc.soa') : type === LEDGER ? t('soa.doc.ledger') : type === 'Customer Outstanding' ? t('soa.doc.balance') : type;
export const periodText = (type: string, from: string, to: string) => (type === LEDGER ? t('soa.period.range', {from, to}) : t('soa.period.asof', {to}));
const sar = (n: number) => `SAR ${Number(n || 0).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
// What ERP found when it compared the statement with receivables.
export function checkText(a: StatementCardData): {text: string; ok: boolean} | null {
  if (a.matched === true) return {text: t('soa.check.ok', {total: sar(a.receivables)}), ok: true};
  if (a.matched !== false) return null;
  if (Math.abs(a.difference) <= 1) return {text: t('soa.check.other'), ok: false};
  return {text: t('soa.check.differs', {diff: sar(a.difference), statement: sar(a.statement), receivables: sar(a.receivables)}), ok: false};
}
