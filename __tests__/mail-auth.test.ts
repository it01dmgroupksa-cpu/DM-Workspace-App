import * as SecureStore from 'expo-secure-store';
import {
  checkMailSession,
  forgetMailSession,
  keepMailSession,
  loadMailSession,
  mailSignIn,
  mailSignInWithOtp,
  recentlyPrimed,
  resetMailWarmth,
  signInMailAtAppLogin,
  sidFrom,
  warmMailSession,
} from '../src/mail/mailAuth';
import {OtpError, TwoFactorNeeded, totpStep} from '../src/twoFactor';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 13, 9, 0, 0);
const store: Map<string, string> = (SecureStore as any).__store;

type Call = {method: string; body: any; credentials: string};
let calls: Call[] = [];
// ERP: method -> answer (status, body, set-cookie).
let answers: Record<string, (body: any) => {status?: number; body?: any; cookie?: string} | 'offline'> = {};
beforeEach(() => {
  store.clear();
  resetMailWarmth();
  calls = [];
  answers = {};
  (global as any).fetch = jest.fn(async (url: string, init: any) => {
    const method = url.replace('https://dmgroup.frappe.cloud/api/method/', '');
    const body = JSON.parse(init.body);
    calls.push({method, body, credentials: init.credentials});
    const answer = answers[method]?.(body) ?? {status: 404, body: {}};
    if (answer === 'offline') throw new TypeError('Network request failed');
    return {
      status: answer.status ?? 200,
      json: async () => answer.body ?? {},
      headers: {get: (k: string) => (k === 'set-cookie' ? answer.cookie ?? null : null)},
    };
  });
});
const whoami = (users: Record<string, string>) => (body: any) =>
  users[body.sid] ? {body: {message: users[body.sid]}} : {status: 403, body: {exc_type: 'PermissionError'}};

describe("Durar Mail's own ERP session", () => {
  it('signs in as a mobile session, with no cookies, and keeps only the session id in the keychain', async () => {
    answers.login = () => ({body: {message: 'Logged In'}, cookie: 'sid=abc123; path=/; HttpOnly, system_user=yes'});
    answers['frappe.auth.get_logged_user'] = whoami({abc123: 'sara@dmgroupksa.com'});
    const signed = await mailSignIn(' sara@dmgroupksa.com ', 'pw');
    expect(signed).toEqual({sid: 'abc123', user: 'sara@dmgroupksa.com'});
    expect(calls[0]).toEqual({method: 'login', body: {usr: 'sara@dmgroupksa.com', pwd: 'pw', device: 'mobile'}, credentials: 'omit'});
    await keepMailSession(signed, true, NOW);
    expect(await loadMailSession()).toEqual({sid: 'abc123', user: 'sara@dmgroupksa.com', signedInAt: NOW});
    expect([...store.values()].join()).not.toContain('pw');
    expect((SecureStore.setItemAsync as jest.Mock).mock.calls.at(-1)[2]).toEqual({keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY});
  });

  it('a wrong password and a two-factor user', async () => {
    answers.login = () => ({status: 401, body: {message: 'Invalid Login. Try again.'}});
    await expect(mailSignIn('sara', 'bad')).rejects.toThrow('Wrong username or password.');
    answers.login = body =>
      body.tmp_id ? {status: 401, body: {_server_messages: JSON.stringify([JSON.stringify({message: 'Incorrect Verification code'})])}} : {body: {tmp_id: 'tmp-1', verification: {method: 'OTP App', setup: true}}};
    await expect(mailSignIn('sara', 'pw')).rejects.toBeInstanceOf(TwoFactorNeeded);
    await expect(mailSignInWithOtp('tmp-1', '000000')).rejects.toBeInstanceOf(OtpError);
  });

  it('the check: alive, ended (403 or Guest), offline; prime puts the cookie in the WebView store', async () => {
    answers['frappe.auth.get_logged_user'] = whoami({good: 'sara@dmgroupksa.com'});
    expect(await checkMailSession('good', true)).toBe('alive');
    expect(calls.at(-1)).toEqual({method: 'frappe.auth.get_logged_user', body: {sid: 'good'}, credentials: 'include'});
    expect(await checkMailSession('gone')).toBe('ended');
    expect(calls.at(-1)?.credentials).toBe('omit');
    answers['frappe.auth.get_logged_user'] = () => ({body: {message: 'Guest'}});
    expect(await checkMailSession('x')).toBe('ended');
    answers['frappe.auth.get_logged_user'] = () => 'offline';
    expect(await checkMailSession('x')).toBe('offline');
    answers['frappe.auth.get_logged_user'] = () => ({status: 502, body: {}});
    expect(await checkMailSession('x')).toBe('offline');
  });

  it('a sign-in by Face ID keeps the first sign-in time; the old session is ended in ERP', async () => {
    store.set('mail.session', JSON.stringify({sid: 'old', user: 'sara@dmgroupksa.com', signedInAt: NOW - 10 * DAY}));
    answers.logout = () => ({body: {}});
    const next = await keepMailSession({sid: 'new', user: 'sara@dmgroupksa.com'}, false, NOW);
    expect(next.signedInAt).toBe(NOW - 10 * DAY);
    await new Promise(r => setTimeout(r, 0));
    expect(calls.find(c => c.method === 'logout')?.body).toEqual({sid: 'old'});
  });

  it('forgetting ends the session in ERP and removes it from the keychain', async () => {
    store.set('mail.session', JSON.stringify({sid: 's1', user: 'u', signedInAt: NOW}));
    answers.logout = () => ({body: {}});
    await forgetMailSession();
    expect(await loadMailSession()).toBeNull();
    await new Promise(r => setTimeout(r, 0));
    expect(calls.map(c => c.method)).toContain('logout');
  });

  it('sidFrom takes the last real sid, never Guest', () => {
    expect(sidFrom('sid=Guest; path=/, sid=real1; path=/')).toBe('real1');
    expect(sidFrom('system_user=yes')).toBeNull();
    expect(sidFrom(null)).toBeNull();
  });
});

describe('opening Mail without waiting for ERP', () => {
  const saved = (sid: string) => store.set('mail.session', JSON.stringify({sid, user: 'sara@dmgroupksa.com', signedInAt: Date.now()}));
  const checks = () => calls.filter(c => c.method === 'frappe.auth.get_logged_user');

  it('warming checks a saved session once, with the cookie, and then counts it as primed for 10 minutes', async () => {
    saved('good');
    answers['frappe.auth.get_logged_user'] = whoami({good: 'sara@dmgroupksa.com'});
    expect(recentlyPrimed('good')).toBe(false);
    await warmMailSession();
    expect(checks()).toEqual([{method: 'frappe.auth.get_logged_user', body: {sid: 'good'}, credentials: 'include'}]);
    expect(recentlyPrimed('good')).toBe(true);
    expect(recentlyPrimed('other')).toBe(false);
    expect(recentlyPrimed('good', Date.now() + 11 * 60_000)).toBe(false);
    await warmMailSession();
    expect(checks()).toHaveLength(1);
  });

  it('nothing saved, an expired session, or one that ended: no prompt, nothing primed', async () => {
    await warmMailSession();
    expect(calls).toEqual([]);
    store.set('mail.session', JSON.stringify({sid: 'old', user: 'sara@dmgroupksa.com', signedInAt: Date.now() - 31 * DAY}));
    await warmMailSession();
    expect(checks()).toEqual([]);
    saved('gone');
    answers['frappe.auth.get_logged_user'] = whoami({});
    await warmMailSession();
    expect(checks()).toHaveLength(1);
    expect(recentlyPrimed('gone')).toBe(false);
  });

  it('a check without the cookie, or one that ends the session, does not count as primed', async () => {
    answers['frappe.auth.get_logged_user'] = whoami({good: 'sara@dmgroupksa.com'});
    await checkMailSession('good');
    expect(recentlyPrimed('good')).toBe(false);
    await checkMailSession('good', true);
    expect(recentlyPrimed('good')).toBe(true);
    answers['frappe.auth.get_logged_user'] = whoami({});
    await checkMailSession('good', true);
    expect(recentlyPrimed('good')).toBe(false);
  });
});

describe("the app's own sign-in signs Mail in too", () => {
  beforeEach(() => {
    answers.login = () => ({body: {message: 'Logged In'}, cookie: 'sid=fresh; path=/'});
    answers.logout = () => ({body: {}});
  });

  it('no Mail session: signs in; a live one of the same person is kept (and the typed password restarts the 30 days)', async () => {
    answers['frappe.auth.get_logged_user'] = whoami({fresh: 'sara@dmgroupksa.com', live: 'sara@dmgroupksa.com'});
    expect(await signInMailAtAppLogin('sara@dmgroupksa.com', 'pw', true, null, NOW)).toBe('signed-in');
    expect((await loadMailSession())?.sid).toBe('fresh');
    store.set('mail.session', JSON.stringify({sid: 'live', user: 'sara@dmgroupksa.com', signedInAt: NOW - 5 * DAY}));
    calls = [];
    expect(await signInMailAtAppLogin('sara@dmgroupksa.com', 'pw', true, null, NOW)).toBe('kept');
    expect(calls.map(c => c.method)).toEqual(['frappe.auth.get_logged_user']);
    expect(await loadMailSession()).toEqual({sid: 'live', user: 'sara@dmgroupksa.com', signedInAt: NOW});
    // by Face ID: kept, the time is not restarted
    store.set('mail.session', JSON.stringify({sid: 'live', user: 'sara@dmgroupksa.com', signedInAt: NOW - 5 * DAY}));
    await signInMailAtAppLogin('sara@dmgroupksa.com', 'pw', false, null, NOW);
    expect((await loadMailSession())?.signedInAt).toBe(NOW - 5 * DAY);
  });

  it('an ended session or another person: signs in again', async () => {
    answers['frappe.auth.get_logged_user'] = whoami({fresh: 'sara@dmgroupksa.com'});
    store.set('mail.session', JSON.stringify({sid: 'dead', user: 'sara@dmgroupksa.com', signedInAt: NOW - DAY}));
    expect(await signInMailAtAppLogin('sara@dmgroupksa.com', 'pw', true, null, NOW)).toBe('signed-in');
    expect((await loadMailSession())?.sid).toBe('fresh');
  });

  it("a two-factor user: the code just entered is reused only while it's current; otherwise Mail asks later", async () => {
    answers.login = body =>
      body.tmp_id ? {body: {message: 'Logged In'}, cookie: 'sid=otp-sid'} : {body: {tmp_id: 'tmp-9', verification: {method: 'OTP App'}}};
    answers['frappe.auth.get_logged_user'] = whoami({'otp-sid': 'sara@dmgroupksa.com'});
    expect(await signInMailAtAppLogin('sara@dmgroupksa.com', 'pw', true, {code: '123456', step: totpStep()}, NOW)).toBe('signed-in');
    expect(calls.find(c => c.body.tmp_id)?.body).toEqual({tmp_id: 'tmp-9', otp: '123456', device: 'mobile'});
    store.clear();
    calls = [];
    expect(await signInMailAtAppLogin('sara@dmgroupksa.com', 'pw', true, {code: '123456', step: totpStep() - 1}, NOW)).toBe('skipped');
    expect(calls.some(c => c.body.tmp_id)).toBe(false);
    expect(await loadMailSession()).toBeNull();
  });

  it('offline: nothing changes and nothing is thrown', async () => {
    answers.login = () => 'offline';
    expect(await signInMailAtAppLogin('sara@dmgroupksa.com', 'pw', true, null, NOW)).toBe('skipped');
  });
});
