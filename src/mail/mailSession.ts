// Durar Mail's sign-in decisions, with no I/O (mailAuth.ts does the requests and the keychain).
//
// Mail is a WebView on ERP's /mail page, and keeps its own ERP "mobile" session, like
// Messenger: signed in for 30 days from the sign-in, then it asks for the password once.
// Within the 30 days a session ERP ended early (a restart, a password change) is replaced
// without typing when Face ID / fingerprint sign-in is on for the same person; otherwise
// Mail asks. The password is never stored by Mail: only the session id, in the keychain.

export const MAIL_SESSION_DAYS = 30;

export type MailSession = {sid: string; user: string; signedInAt: number};

// What a check of the saved session found: ERP took it, said it is over, or could not be reached.
export type CheckOutcome = 'alive' | 'ended' | 'offline';

export type AskReason = 'none' | 'expired' | 'ended';
export type FirstStep = {kind: 'ask'; reason: AskReason} | {kind: 'check'; session: MailSession};
export type NextStep = {kind: 'open'} | {kind: 'biometric'} | {kind: 'ask'; reason: AskReason};

const sameUser = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

// A phone clock behind the sign-in time (set wrong, or reset) is not a reason to ask:
// the server still ends a session it no longer accepts.
export const mailExpired = (s: MailSession, now = Date.now()) =>
  now - s.signedInAt > MAIL_SESSION_DAYS * 86_400_000;

// Opening Mail: no session or a month-old one → the sign-in form; otherwise ask ERP.
export function firstStep(saved: MailSession | null, now = Date.now()): FirstStep {
  if (!saved) return {kind: 'ask', reason: 'none'};
  if (mailExpired(saved, now)) return {kind: 'ask', reason: 'expired'};
  return {kind: 'check', session: saved};
}

// After asking ERP. Offline still opens: the page shows its own offline state and
// catches up when the phone is back online.
export function afterCheck(
  saved: MailSession,
  outcome: CheckOutcome,
  biometricUser: string | null,
): NextStep {
  if (outcome !== 'ended') return {kind: 'open'};
  if (sameUser(biometricUser, saved.user)) return {kind: 'biometric'};
  return {kind: 'ask', reason: 'ended'};
}

// The session after signing in again. A sign-in again for the same person within the 30
// days keeps the first sign-in time, so only the password (not Face ID) restarts them.
export function renewed(
  old: MailSession | null,
  sid: string,
  user: string,
  now = Date.now(),
): MailSession {
  const keep = old && sameUser(old.user, user) && !mailExpired(old, now);
  return {sid, user, signedInAt: keep ? old.signedInAt : now};
}

// The app's own password sign-in signs Mail in too, unless Mail already has a live
// session for the same person (one ERP session, not one per app start).
export function atAppSignIn(
  saved: MailSession | null,
  username: string,
  now = Date.now(),
): 'keep-if-alive' | 'sign-in' {
  return saved && sameUser(saved.user, username) && !mailExpired(saved, now)
    ? 'keep-if-alive'
    : 'sign-in';
}

export function readSaved(raw: string | null | undefined): MailSession | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw);
    if (
      s &&
      typeof s.sid === 'string' &&
      s.sid &&
      typeof s.user === 'string' &&
      s.user &&
      typeof s.signedInAt === 'number' &&
      Number.isFinite(s.signedInAt)
    )
      return {sid: s.sid, user: s.user, signedInAt: s.signedInAt};
  } catch {
    /* not a session */
  }
  return null;
}
