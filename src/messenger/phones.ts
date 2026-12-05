// Phone numbers and email addresses in a message, so they can be tapped like web links.
// A number only counts when it looks like one people dial here: a Saudi mobile or
// landline, a 920 / 800 service number, or an international number starting with + or 00.
// Dates, times, amounts and invoice or order numbers must stay plain text.

// Eastern Arabic and Persian digits (٠١٢ / ۰۱۲) read as 0–9. Each is one character, so
// positions found in the converted text are the same in the original.
export const westernDigits = (text: string) =>
  text.replace(/[٠-٩۰-۹]/g, d => String(d.charCodeAt(0) % 16));

// One space or dash may sit between any two digits (050 123 4567, 050-123-4567).
const SEP = '[ -]?';
const SAUDI = `(?:(?:\\+|00)966${SEP}|966${SEP}|0)(?:5\\d|1[1-7])(?:${SEP}\\d){7}`;
const SERVICE = `(?:920(?:${SEP}\\d){6}|800(?:${SEP}\\d){7})`;
const INTERNATIONAL = `(?:\\+|00)[1-9](?:${SEP}\\d){7,13}`;
// Not part of a longer number or word: "0501234567-2", "05012345678", "1.5" all stay text.
const END = '(?![\\p{L}\\p{N}]|[-.:/]\\d)';
export const PHONE_SOURCE = `(?:${SAUDI}|${SERVICE}|${INTERNATIONAL})${END}`;

export const EMAIL_SOURCE =
  '[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*\\.[A-Za-z]{2,}(?![A-Za-z0-9-])';

// A number glued to a word or code ("INV-0501234567", "#0501234567", "SO/0501234567") is a
// reference, not a phone.
const GLUED = /[\p{L}\p{N}\p{M}_\-/.#@\\]/u;
// Words that say the number after them is a reference, in English and Arabic.
const REFERENCE =
  /(?:^|[^\p{L}])(?:invoice|inv|bill|po|p\.o|order|ref|reference|id|iqama|account|acct|acc|iban|cr|vat|tax|serial|s\/n|tracking|awb|فاتورة|طلب|أمر شراء|حساب|هوية|إقامة|اقامة|سجل|مرجع|شحنة)\.?\s*(?:no\.?|number|num|#|رقم)?\s*[:#-]?\s*$/iu;

// Whether a phone-shaped match at `start` in `text` really is a phone number.
export function isPhoneAt(text: string, start: number) {
  if (start > 0 && GLUED.test(text[start - 1])) return false;
  return !REFERENCE.test(text.slice(Math.max(0, start - 24), start));
}

// The number to dial: digits only, with + for an international one.
export function dialNumber(text: string) {
  const digits = westernDigits(text).replace(/\D/g, '');
  if (text.trim().startsWith('+')) return '+' + digits;
  if (digits.startsWith('00')) return '+' + digits.slice(2);
  if (/^966\d{9}$/.test(digits)) return '+' + digits;
  return digits;
}

// The number as WhatsApp wants it (country code, no +), or null for one that can't be on
// WhatsApp (920 / 800 service numbers).
export function whatsappNumber(text: string) {
  const dial = dialNumber(text);
  if (dial.startsWith('+')) return dial.slice(1);
  if (/^0[15]\d{8}$/.test(dial)) return '966' + dial.slice(1);
  return null;
}
