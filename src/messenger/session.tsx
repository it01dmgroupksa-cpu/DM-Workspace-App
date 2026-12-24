import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react';
import {AppState} from 'react-native';
import * as SecureStore from 'expo-secure-store';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {ERP_ORIGIN} from './config';
import {nativeCalls} from './nativeCalls';
import {logError} from './errorLog';
import {callActive, onCallActiveChange} from './callActive';
import {
  OtpError,
  TwoFactorNeeded,
  otpError,
  twoFactorFrom,
} from '../twoFactor';

// Messenger has its own ERP session, separate from the rest of the app (which asks for
// the password every time it opens). It is a Frappe "mobile" session: ERP keeps it for
// 30 days of inactivity, and this app signs it out 30 days after sign-in so everyone
// enters their password at least once a month. A password change or a disabled
// account ends it in ERP at once. The password itself is never stored.
//
// Requests send the session id in the body and never use the shared cookie jar
// (credentials: 'omit'), so signing in or out of the other tabs, even as someone
// else, can't change who Messenger is signed in as.
export const SESSION_DAYS = 30;
const KEY = 'messenger.session';
const LAST_USER = 'messenger.lastUser';
const STORE = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
};

export type Session = {sid: string; user: string; signedInAt: number};
type Status = 'loading' | 'signedOut' | 'signedIn';

let current: Session | null = null;
let onEnded: ((notice: string) => void) | null = null;
// Each gets `wipe`: true when the employee signed out on purpose.
const beforeSignOut = new Set<(wipe: boolean) => Promise<void>>();

export const currentSession = () => current;
// The saved session is read once at start. A notification's Reply or Mark as read can
// arrive before that (the app was started for it), so it waits for the answer.
let known = false;
const whenKnown = new Set<() => void>();
export const sessionKnown = () => known;
export function sessionReady(timeoutMs = 10_000): Promise<Session | null> {
  if (known) return Promise.resolve(current);
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      whenKnown.delete(done);
      resolve(current);
    };
    const timer = setTimeout(done, timeoutMs);
    whenKnown.add(done);
  });
}
// A phone clock behind the sign-in time (set wrong, or a dead battery reset it) is not a
// reason to sign out: the server still ends a session it no longer accepts.
export const expired = (s: Session, now = Date.now()) =>
  now - s.signedInAt > SESSION_DAYS * 86_400_000;
// Background code started by the OS without the app's screens (an Android background task
// runs index.js but never mounts ChatSessionProvider) reads the saved session itself, the
// same way the provider does. Null when no one is signed in or the month is up.
export async function loadSavedSession(): Promise<Session | null> {
  if (known) return current;
  let saved: Session | null = null;
  try {
    const raw = await SecureStore.getItemAsync(KEY, STORE);
    saved = raw ? JSON.parse(raw) : null;
  } catch {
    saved = null;
  }
  // The provider may have read it meanwhile: its answer wins.
  if (known) return current;
  if (!saved?.sid || !saved.user || !saved.signedInAt || expired(saved)) return null;
  current = saved;
  known = true;
  [...whenKnown].forEach(done => done());
  return current;
}
// Push unregistering and the like, while the session can still make requests.
export function onBeforeSignOut(fn: (wipe: boolean) => Promise<void>) {
  beforeSignOut.add(fn);
  return () => {
    beforeSignOut.delete(fn);
  };
}

export class ErpError extends Error {
  // body: ERP's error answer, kept in memory to tell a wrong sign-in code from an
  // expired one. Never logged.
  constructor(
    message: string,
    readonly status: number,
    readonly body: any = null,
  ) {
    super(message);
  }
}
// One ERP API call, as the given session (or none, for login).
export async function erpCall<T = any>(
  method: string,
  body: Record<string, unknown>,
  sid?: string | null,
  timeoutMs = 30_000,
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  let json: any = {};
  try {
    response = await fetch(`${ERP_ORIGIN}/api/method/${method}`, {
      method: 'POST',
      credentials: 'omit',
      headers: {Accept: 'application/json', 'Content-Type': 'application/json'},
      body: JSON.stringify(sid ? {...body, sid} : body),
      signal: controller.signal,
    });
    learnClock(response);
    json = await response.json().catch(() => ({}));
  } catch (cause: any) {
    logError('erp', `Network request failed: ${cause?.name === 'AbortError' ? 'timed out' : cause?.message || 'no connection'}`, {method});
    throw new ErpError('No connection. Check your network.', 0);
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok || json.exc || json.exc_type) {
    const error = new ErpError(errorText(json, response.status), response.status, json);
    // ERP refusing an expired sign-in is not an error worth reporting; everything else is.
    if (response.status !== 401) logError('erp', error, {method, status: response.status});
    throw error;
  }
  return {message: json.message as T, response, body: json};
}
// The server's clock against this phone's, from a reply's Date header (to the second):
// CallKit (iPhone) and the call push (Android) judge a late ring by it, so a phone with a
// wrong clock still rings.
let clockLearnedAt = 0;
function learnClock(response: Response) {
  const now = Date.now();
  if (now - clockLearnedAt < 10 * 60_000) return;
  const server = Date.parse(response.headers?.get?.('date') ?? '');
  if (!Number.isFinite(server)) return;
  clockLearnedAt = now;
  nativeCalls.setClockOffset(server - now);
}
// ERP's own words from an error: every message, not only the first. A refused approval often comes as
// two, what is wrong ("Credit limit has been crossed…") and who can solve it.
export function serverText(raw: unknown) {
  let list: unknown = [];
  try {
    list = JSON.parse(String(raw || '[]'));
  } catch {
    return '';
  }
  const texts = (Array.isArray(list) ? list : []).map(item => {
    let message: unknown = item;
    try {
      const parsed = typeof item === 'string' ? JSON.parse(item) : item;
      message = parsed?.message ?? parsed;
    } catch {
      /* plain text */
    }
    if (typeof message !== 'string') return '';
    return message
      .replace(/<li[^>]*>/gi, '\n• ')
      .replace(/<br[^>]*>|<\/(p|div|ul|ol|tr|h\d)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/[ \t]*\n\s*/g, '\n')
      .trim();
  });
  return [...new Set(texts.filter(Boolean))].join('\n').slice(0, 1200);
}
export function errorText(body: any, status: number) {
  const words = serverText(body._server_messages);
  if (words) return words;
  let detail = '';
  if (
    !detail &&
    body.message &&
    typeof body.message === 'string' &&
    status >= 400
  )
    detail = body.message;
  if (!detail && (status === 401 || status === 403))
    detail = 'Your Messenger sign-in ended. Sign in again.';
  return String(detail || body.exception || 'Messenger request failed')
    .replace(/<[^>]+>/g, '')
    .slice(0, 300);
}
// The session cookie Frappe sets on login: on both platforms the header is readable
// even though cookies are off for this request.
export function sidFrom(setCookie: string | null) {
  const found = [
    ...String(setCookie || '').matchAll(/(?:^|[\s,;])sid=([^;,\s]+)/g),
  ]
    .map(m => m[1])
    .filter(v => v && v !== 'Guest');
  return found[found.length - 1] || null;
}

// Signing in checks the password, who it is and that the chat module is allowed.
// A two-factor user gets TwoFactorNeeded; then signInWithOtp finishes.
export async function signIn(
  username: string,
  password: string,
): Promise<Session> {
  let login;
  try {
    login = await erpCall('login', {
      usr: username.trim(),
      pwd: password,
      device: 'mobile',
    });
  } catch (error: any) {
    if (
      error.status === 401 ||
      /invalid login|incorrect password|not allowed/i.test(error.message)
    )
      throw new Error('Wrong username or password.');
    throw error;
  }
  const sid = sidFrom(login.response.headers.get('set-cookie'));
  if (!sid) {
    const challenge = twoFactorFrom(login.body);
    if (challenge) throw new TwoFactorNeeded(challenge);
    throw new Error("ERP didn't start a session. Try again.");
  }
  return finishSignIn(sid);
}

// Second step for a two-factor user: the authenticator code for the pending sign-in.
// Throws an OtpError. Neither the code nor tmpId is stored or logged.
export async function signInWithOtp(
  tmpId: string,
  otp: string,
): Promise<Session> {
  let login;
  try {
    login = await erpCall('login', {tmp_id: tmpId, otp, device: 'mobile'});
  } catch (error: any) {
    throw otpError(error.status ?? 0, error.body);
  }
  const sid = sidFrom(login.response.headers.get('set-cookie'));
  if (!sid) throw otpError(400, login.body);
  return finishSignIn(sid);
}

async function finishSignIn(sid: string): Promise<Session> {
  try {
    const {message: user} = await erpCall<string>(
      'frappe.auth.get_logged_user',
      {},
      sid,
    );
    const {message: flags} = await erpCall<any>(
      'frappe.client.get_value',
      {
        doctype: 'Employee',
        filters: {user_id: user},
        fieldname: ['custom_allow_app', 'custom_allow_chat_module'],
      },
      sid,
    );
    if (!flags?.custom_allow_app || !flags?.custom_allow_chat_module)
      throw new Error(
        "Messenger isn't turned on for your account. Ask HR to allow the chat module.",
      );
    return {sid, user, signedInAt: Date.now()};
  } catch (error) {
    erpCall('logout', {}, sid).catch(() => {});
    throw error;
  }
}

// Why the app's sign-in couldn't sign Messenger in too, in a few plain words.
export function whyMessengerSignInFailed(error: any): string {
  if (error instanceof TwoFactorNeeded) return 'It needs your authenticator code.';
  if (error instanceof OtpError)
    return error.kind === 'network'
      ? 'No connection.'
      : "The authenticator code didn't work for it.";
  const message = String(error?.message || '');
  if (error?.status === 0 || /no connection|network/i.test(message))
    return 'No connection.';
  if (/isn't turned on/i.test(message))
    return 'Your account has no chat access. Ask HR to allow the chat module.';
  return message || 'Something went wrong.';
}

const Context = createContext<{
  status: Status;
  session: Session | null;
  notice: string;
  signIn: (username: string, password: string) => Promise<void>;
  verifyOtp: (tmpId: string, otp: string, username: string) => Promise<void>;
  signOut: (notice?: string) => Promise<void>;
  explain: (notice: string) => void;
  lastUser: string;
} | null>(null);

export function ChatSessionProvider({children}: {children: React.ReactNode}) {
  const [status, setStatus] = useState<Status>('loading');
  const [session, setSession] = useState<Session | null>(null);
  const [notice, setNotice] = useState('');
  const [lastUser, setLastUser] = useState('');

  const apply = useCallback((next: Session | null, message = '') => {
    current = next;
    known = true;
    [...whenKnown].forEach(done => done());
    setSession(next);
    setStatus(next ? 'signedIn' : 'signedOut');
    setNotice(message);
  }, []);
  // Why Messenger isn't signed in, shown on its sign-in screen (the app's own sign-in
  // tried to sign Messenger in too, and couldn't).
  const explain = useCallback((message: string) => {
    if (!current) setNotice(message);
  }, []);
  const signOut = useCallback(
    // No message: the employee chose to sign out, so their chats leave the phone.
    async (message = '', wipe = !message) => {
      const s = current;
      if (!s) return apply(null, message);
      for (const fn of [...beforeSignOut]) await fn(wipe).catch(() => {});
      current = null; // no more requests as this session
      await SecureStore.deleteItemAsync(KEY, STORE).catch(() => {});
      erpCall('logout', {}, s.sid).catch(() => {});
      apply(null, message);
    },
    [apply],
  );
  // A request found the session over (password changed, account disabled, expired).
  useEffect(() => {
    onEnded = message => {
      if (current) signOut(message);
    };
    return () => {
      onEnded = null;
    };
  }, [signOut]);

  // Monthly sign-out, checked on start, on returning to the app and every hour.
  // Never in the middle of a call: it waits until the call is over.
  const check = useCallback(() => {
    if (current && expired(current) && !callActive())
      signOut(
        `For security, Messenger asks for your password every ${SESSION_DAYS} days. Sign in again.`,
      );
  }, [signOut]);
  useEffect(() => {
    (async () => {
      // Both read at once: the chats wait for this (status 'loading').
      const lastRead = AsyncStorage.getItem(LAST_USER).catch(() => null);
      let saved: Session | null = null;
      try {
        const raw = await SecureStore.getItemAsync(KEY, STORE);
        saved = raw ? JSON.parse(raw) : null;
      } catch {
        saved = null;
      }
      setLastUser((await lastRead) || '');
      if (!saved?.sid || !saved.user || !saved.signedInAt) return apply(null);
      apply(saved);
      check();
      // Chat access can be withdrawn in ERP; recheck quietly on each start.
      if (current)
        erpCall<any>(
          'frappe.client.get_value',
          {
            doctype: 'Employee',
            filters: {user_id: saved.user},
            fieldname: ['custom_allow_app', 'custom_allow_chat_module'],
          },
          saved.sid,
        )
          .then(({message: flags}) => {
            if (!flags?.custom_allow_app || !flags?.custom_allow_chat_module)
              signOut("Messenger isn't turned on for your account anymore.");
          })
          .catch((error: ErpError) => {
            if (error.status === 401 || error.status === 403)
              signOut('Your Messenger sign-in ended. Sign in again.');
          });
    })();
    const sub = AppState.addEventListener(
      'change',
      state => state === 'active' && check(),
    );
    const timer = setInterval(check, 3_600_000);
    // A sign-out held back for a call happens when the call ends.
    const stopCall = onCallActiveChange(() => !callActive() && check());
    return () => {
      sub.remove();
      clearInterval(timer);
      stopCall();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const keep = useCallback(
    async (next: Session, username: string) => {
      if (current && current.sid !== next.sid) await signOut();
      await SecureStore.setItemAsync(KEY, JSON.stringify(next), STORE);
      await AsyncStorage.setItem(LAST_USER, username.trim()).catch(() => {});
      setLastUser(username.trim());
      apply(next);
    },
    [apply, signOut],
  );
  const doSignIn = useCallback(
    async (username: string, password: string) =>
      keep(await signIn(username, password), username),
    [keep],
  );
  const verifyOtp = useCallback(
    async (tmpId: string, otp: string, username: string) =>
      keep(await signInWithOtp(tmpId, otp), username),
    [keep],
  );

  return (
    <Context.Provider
      value={{
        status,
        session,
        notice,
        signIn: doSignIn,
        verifyOtp,
        signOut,
        explain,
        lastUser,
      }}>
      {children}
    </Context.Provider>
  );
}
export function useChatSession() {
  const value = useContext(Context);
  if (!value)
    throw new Error('useChatSession must be used inside ChatSessionProvider');
  return value;
}
// Called by the relay when ERP says the session is no longer valid.
export function sessionEnded(message: string) {
  onEnded?.(message);
}
