import {currentSession, erpCall} from './session';
import {language, t} from './i18n';

// The DM Forms bot (panel: lib/messenger/dm-forms.ts, flag messenger.dm_forms): leave, loan and the other company forms. ERP's durar_dm_forms, called
// as the signed-in person, says which forms they may send and describes every field; the app only draws them, so a new
// form or field needs no app update.
export type DmFormsConfig = {conversationId: string};
type Words = Record<string, any>;
export type FormField = Words & {
  key: string;
  type: string; // text, longtext, number, date, choice, check, file; anything newer is drawn as text
  required?: number;
  options?: (Words & {value: string})[];
  show_if?: {key: string; value: unknown};
};
// A form with a url is a page to open (a meeting booking), not something to fill in.
export type DmForm = Words & {id: string; check?: number; url?: string; fields: FormField[]};
// A row's own action (a handover's receiver): "ask" is the question whose answer is sent with it.
export type FormAction = Words & {id: string; ask?: string};
export type FormRow = Words & {form: string; name: string; title: string; tone: string; can_withdraw?: number; actions?: FormAction[]};
export type FormValues = Record<string, string | number>;
export type FormFile = {name: string; base64: string};

export function readDmForms(raw: any): DmFormsConfig | null {
  return raw && typeof raw.conversationId === 'string' && raw.conversationId ? {conversationId: raw.conversationId} : null;
}
export const newFormId = () => `df${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
// ERP's own words, in the person's language where ERP has them.
export const word = (o: Words, key: string): string => String((language() === 'ar' && o[`${key}_ar`]) || o[key] || '');

export const fieldShown = (f: FormField, values: FormValues) => !f.show_if || String(values[f.show_if.key] ?? '') === String(f.show_if.value);
// What is sent: the fields that show, trimmed.
export function shownValues(form: DmForm, values: FormValues): FormValues {
  const out: FormValues = {};
  for (const f of form.fields) {
    if (f.type === 'file' || !fieldShown(f, values)) continue;
    const v = values[f.key];
    out[f.key] = f.type === 'check' ? (v ? 1 : 0) : String(v ?? '').trim();
  }
  return out;
}
export const missingFields = (form: DmForm, values: FormValues) =>
  form.fields.filter(f => f.required && f.type !== 'file' && f.type !== 'check' && fieldShown(f, values) && !String(values[f.key] ?? '').trim());
// The days and balance only need the choices and dates, not the texts.
export const canCheck = (form: DmForm, values: FormValues) => !!form.check && !missingFields(form, values).some(f => f.type === 'choice' || f.type === 'date' || f.type === 'number');

async function ask(args: Record<string, unknown>, timeout = 60_000) {
  const sid = currentSession()?.sid;
  if (!sid) throw new Error(t('sign.in.to.messenger'));
  return (await erpCall('durar_dm_forms', args, sid, timeout)).message;
}
export const loadForms = async (): Promise<DmForm[]> => (await ask({action: 'forms', v: 2}))?.forms || [];
export const myForms = async (): Promise<FormRow[]> => (await ask({action: 'history'}))?.requests || [];
export const checkForm = (form: DmForm, values: FormValues): Promise<Words & {ok: number}> =>
  ask({action: 'check', form: form.id, values: JSON.stringify(shownValues(form, values))});
// The same clientId again (a retry after a dropped connection) answers with the same request, never a second one.
export const sendForm = (form: DmForm, clientId: string, values: FormValues, file: FormFile | null): Promise<{name: string; state: string}> =>
  ask(
    {
      action: 'submit',
      form: form.id,
      client_id: clientId,
      values: JSON.stringify(shownValues(form, values)),
      ...(file ? {file: file.base64, file_name: file.name} : {}),
    },
    120_000,
  );
export const withdrawForm = (row: FormRow) => ask({action: 'withdraw', form: row.form, name: row.name});
export const actOnForm = (row: FormRow, act: string, text = '') => ask({action: 'act', form: row.form, name: row.name, act, text});

export const FILE_MAX = 8 * 1024 * 1024;
export async function readBase64(uri: string): Promise<string> {
  const blob = await (await fetch(uri)).blob();
  return new Promise((ok, no) => {
    const reader = new FileReader();
    reader.onload = () => ok(String(reader.result).split(',')[1] || '');
    reader.onerror = () => no(new Error(t('df.file.unread')));
    reader.readAsDataURL(blob);
  });
}
