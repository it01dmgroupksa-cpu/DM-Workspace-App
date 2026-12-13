import * as SecureStore from 'expo-secure-store';
import {MAIL_ORIGIN} from './mailLinks';
import {
  atAppSignIn,
  firstStep,
  readSaved,
  renewed,
  type CheckOutcome,
  type MailSession,
} from './mailSession';
import {TwoFactorNeeded, otpError, totpStep, twoFactorFrom} from '../twoFactor';

// Durar Mail's own ERP session: the requests and the keychain (the decisions are in
// mailSession.ts). Like Messenger's, it is a Frappe "mobile" session made by its own
// sign-in; the password is never stored, only the session id, in the keychain
// (Android: keystore), readable after the phone's first unlock and never backed up.
//
// The WebView needs the session as ERP's `sid` cookie. ERP sets that cookie on every
// answer to a request made with a session, so checking the session with the phone's
// cookies on (credentials: 'include') also puts it in the cookie store the WebView uses
// (Android: the one store; iPhone: shared into the WebView by sharedCookiesEnabled).
// Every other request here leaves the cookie store alone (credentials: 'omit').

const KEY = 'mail.session';
const STORE = {keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY};

export async function loadMailSession(): Promise<MailSession | null> {
  try {
    return readSaved(await SecureStore.getItemAsync(KEY, STORE));
  } catch {
    return null;
  }
}
export async function saveMailSession(s: MailSession) {
  await SecureStore.setItemAsync(KEY, JSON.stringify(s), STORE);
}
// Forgets the session on the phone and ends it in ERP (best effort).
export async function forgetMailSession() {
  const s = await loadMailSession();
  await SecureStore.deleteItemAsync(KEY, STORE).catch(() => {});
  if (s) erp('logout', {}, s.sid).catch(() => {});
}

export class MailAuthError extends Error {
  constructor(message: string, readonly status: number, readonly body: any = null) {
    super(message);
  }
}
type Reply = {status: number; body: any; setCookie: string | null};

async function erp(method: string, body: Record<string, unknown>, sid?: string | null, withCookies = false): Promise<Reply> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch(`${MAIL_ORIGIN}/api/method/${method}`, {
      method: 'POST',
      credentials: withCookies ? 'include' : 'omit',
      headers: {Accept: 'application/json', 'Content-Type': 'application/json'},
      body: JSON.stringify(sid ? {...body, sid} : body),
      signal: controller.signal,
    });
    const json = await response.json().catch(() => ({}));
    return {status: response.status, body: json, setCookie: response.headers?.get?.('set-cookie') ?? null};
  } catch {
    throw new MailAuthError('No connection. Check your network.', 0);
  } finally {
    clearTimeout(timer);
  }
}
const failed = (r: Reply) => r.status < 200 || r.status >= 300 || !!r.body?.exc || !!r.body?.exc_type;

// The session cookie from a sign-in's answer (readable on both platforms).
export function sidFrom(setCookie: string | null) {
  const found = [...String(setCookie || '').matchAll(/(?:^|[\s,;])sid=([^;,\s]+)/g)]
    .map(m => m[1])
    .filter(v => v && v !== 'Guest');
  return found[found.length - 1] || null;
}

// Is the session still good? prime: also put it in the WebView's cookie store.
export async function checkMailSession(sid: string, prime = false): Promise<CheckOutcome> {
  let r: Reply;
  try {
    r = await erp('frappe.auth.get_logged_user', {}, sid, prime);
  } catch {
    return 'offline';
  }
  const outcome: CheckOutcome =
    r.status === 401 || r.status === 403
      ? 'ended'
      : failed(r)
        ? r.status >= 500
          ? 'offline'
          : 'ended'
        : typeof r.body?.message === 'string' && r.body.message && r.body.message !== 'Guest'
          ? 'alive'
          : 'ended';
  if (outcome === 'alive' && prime) primed = {sid, at: Date.now()};
  else if (outcome === 'ended' && primed?.sid === sid) primed = null;
  return outcome;
}

// Opening Mail need not wait for ERP. A check that found the session alive also put its
// cookie in the WebView's store, so for a while after one the page can open at once (if
// the cookie did end meanwhile, the page says so and the screen checks again).
const PRIMED_FOR_MS = 10 * 60_000;
let primed: {sid: string; at: number} | null = null;
export function recentlyPrimed(sid: string, now = Date.now()): boolean {
  return !!primed && primed.sid === sid && now - primed.at >= 0 && now - primed.at < PRIMED_FOR_MS;
}
// At app start and when the app comes back: a saved Mail session is checked (and primed)
// in the background, at most once per PRIMED_FOR_MS; never a sign-in, never a prompt.
let warming: Promise<void> | null = null;
export function warmMailSession(): Promise<void> {
  if (warming) return warming;
  warming = (async () => {
    const saved = await loadMailSession();
    const step = firstStep(saved);
    if (step.kind !== 'check' || recentlyPrimed(step.session.sid)) return;
    await checkMailSession(step.session.sid, true);
  })()
    .catch(() => {})
    .finally(() => {
      warming = null;
    });
  return warming;
}
// Tests: forget the last check.
export function resetMailWarmth() {
  primed = null;
  warming = null;
}

async function userOf(sid: string): Promise<string> {
  const r = await erp('frappe.auth.get_logged_user', {}, sid);
  const user = r.body?.message;
  if (failed(r) || typeof user !== 'string' || !user || user === 'Guest') {
    erp('logout', {}, sid).catch(() => {});
    throw new MailAuthError("ERP didn't start a session. Try again.", r.status, r.body);
  }
  return user;
}

// Password sign-in. A two-factor user gets TwoFactorNeeded; mailSignInWithOtp finishes.
export async function mailSignIn(username: string, password: string): Promise<{sid: string; user: string}> {
  const r = await erp('login', {usr: username.trim(), pwd: password, device: 'mobile'});
  const sid = failed(r) ? null : sidFrom(r.setCookie);
  if (!sid) {
    const challenge = twoFactorFrom(r.body);
    if (challenge) throw new TwoFactorNeeded(challenge);
    if (r.status === 401 || /invalid login|incorrect password|not allowed/i.test(JSON.stringify(r.body ?? '')))
      throw new MailAuthError('Wrong username or password.', r.status);
    throw new MailAuthError("ERP didn't start a session. Try again.", r.status, r.body);
  }
  return {sid, user: await userOf(sid)};
}

// The authenticator code for a pending sign-in. Throws an OtpError. Never stored.
export async function mailSignInWithOtp(tmpId: string, otp: string): Promise<{sid: string; user: string}> {
  let r: Reply;
  try {
    r = await erp('login', {tmp_id: tmpId, otp, device: 'mobile'});
  } catch {
    throw otpError(0, null);
  }
  const sid = failed(r) ? null : sidFrom(r.setCookie);
  if (!sid) throw otpError(r.status || 400, r.body);
  return {sid, user: await userOf(sid)};
}

// Keeps a new session. typed: the person typed the password just now, so the 30 days start
// again; a sign-in by Face ID keeps the first sign-in's time (mailSession.renewed).
export async function keepMailSession(signed: {sid: string; user: string}, typed: boolean, now = Date.now()): Promise<MailSession> {
  const old = await loadMailSession();
  const next = typed ? {sid: signed.sid, user: signed.user, signedInAt: now} : renewed(old, signed.sid, signed.user, now);
  await saveMailSession(next);
  if (old && old.sid !== next.sid) erp('logout', {}, old.sid).catch(() => {});
  return next;
}

// The app's own sign-in signs Mail in too (one password entry for the month). It runs
// alongside the app's start and never shows anything: if it can't, Mail asks when opened.
// otp: the authenticator code just entered, reused only while it is still the current code.
export async function signInMailAtAppLogin(
  username: string,
  password: string,
  typed: boolean,
  otp: {code: string; step: number} | null = null,
  now = Date.now(),
): Promise<'kept' | 'signed-in' | 'skipped'> {
  try {
    const saved = await loadMailSession();
    if (atAppSignIn(saved, username, now) === 'keep-if-alive' && saved) {
      const outcome = await checkMailSession(saved.sid);
      if (outcome !== 'ended') {
        if (typed && outcome === 'alive') await saveMailSession({...saved, signedInAt: now});
        return 'kept';
      }
    }
    let signed;
    try {
      signed = await mailSignIn(username, password);
    } catch (error) {
      if (otp && error instanceof TwoFactorNeeded && totpStep() === otp.step)
        signed = await mailSignInWithOtp(error.challenge.tmpId, otp.code);
      else throw error;
    }
    await keepMailSession(signed, typed, now);
    return 'signed-in';
  } catch {
    return 'skipped';
  }
}
