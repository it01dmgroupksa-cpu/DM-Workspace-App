import {
  MAIL_SESSION_DAYS,
  afterCheck,
  atAppSignIn,
  firstStep,
  mailExpired,
  readSaved,
  renewed,
  type MailSession,
} from '../src/mail/mailSession';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 13, 9, 0, 0);
const session = (over: Partial<MailSession> = {}): MailSession => ({
  sid: 'sid-1',
  user: 'sara@dmgroupksa.com',
  signedInAt: NOW - 3 * DAY,
  ...over,
});

describe('Durar Mail session: what opening Mail does', () => {
  it('signed in 30 days: no session asks, a fresh one is checked, a month-old one asks once', () => {
    expect(MAIL_SESSION_DAYS).toBe(30);
    expect(firstStep(null, NOW)).toEqual({kind: 'ask', reason: 'none'});
    expect(firstStep(session(), NOW)).toEqual({kind: 'check', session: session()});
    expect(firstStep(session({signedInAt: NOW - 29.9 * DAY}), NOW).kind).toBe('check');
    expect(firstStep(session({signedInAt: NOW - 30 * DAY - 1}), NOW)).toEqual({kind: 'ask', reason: 'expired'});
  });

  it("a phone clock behind the sign-in time is not a reason to ask (the server still ends a session it won't take)", () => {
    expect(mailExpired(session({signedInAt: NOW + 5 * DAY}), NOW)).toBe(false);
    expect(firstStep(session({signedInAt: NOW + 5 * DAY}), NOW).kind).toBe('check');
  });

  it('after the check: alive opens; offline opens (the page says it is offline); ended signs in again with Face ID when it is saved for this person, else asks', () => {
    const s = session();
    expect(afterCheck(s, 'alive', null)).toEqual({kind: 'open'});
    expect(afterCheck(s, 'offline', null)).toEqual({kind: 'open'});
    expect(afterCheck(s, 'ended', 'Sara@DMGroupKSA.com ')).toEqual({kind: 'biometric'});
    expect(afterCheck(s, 'ended', 'omar@dmgroupksa.com')).toEqual({kind: 'ask', reason: 'ended'});
    expect(afterCheck(s, 'ended', null)).toEqual({kind: 'ask', reason: 'ended'});
  });

  it('a silent sign-in again keeps the first sign-in time, so the 30 days are not restarted by it', () => {
    const old = session({signedInAt: NOW - 20 * DAY});
    expect(renewed(old, 'sid-2', 'sara@dmgroupksa.com', NOW)).toEqual({sid: 'sid-2', user: 'sara@dmgroupksa.com', signedInAt: NOW - 20 * DAY});
    // someone else, or no earlier session: a new 30 days
    expect(renewed(old, 'sid-3', 'omar@dmgroupksa.com', NOW)).toEqual({sid: 'sid-3', user: 'omar@dmgroupksa.com', signedInAt: NOW});
    expect(renewed(null, 'sid-4', 'sara@dmgroupksa.com', NOW).signedInAt).toBe(NOW);
    // an expired one never carries its time over
    expect(renewed(session({signedInAt: NOW - 31 * DAY}), 'sid-5', 'sara@dmgroupksa.com', NOW).signedInAt).toBe(NOW);
  });

  it("the app's own sign-in: keeps a live session of the same person, otherwise signs Mail in too", () => {
    expect(atAppSignIn(null, 'sara@dmgroupksa.com', NOW)).toBe('sign-in');
    expect(atAppSignIn(session(), ' SARA@dmgroupksa.com', NOW)).toBe('keep-if-alive');
    expect(atAppSignIn(session(), 'omar@dmgroupksa.com', NOW)).toBe('sign-in');
    expect(atAppSignIn(session({signedInAt: NOW - 31 * DAY}), 'sara@dmgroupksa.com', NOW)).toBe('sign-in');
    // a username that is not the email (ERP accepts both): compared as given, so it signs in
    expect(atAppSignIn(session(), 'sara', NOW)).toBe('sign-in');
  });

  it('a saved value that is not a session reads as none', () => {
    expect(readSaved(JSON.stringify(session()))).toEqual(session());
    for (const raw of [null, '', 'nope', '{}', JSON.stringify({sid: 'x', user: 'u'}), JSON.stringify({sid: '', user: 'u', signedInAt: 1}), JSON.stringify({sid: 'x', user: 'u', signedInAt: 'yesterday'})])
      expect(readSaved(raw)).toBeNull();
  });
});
