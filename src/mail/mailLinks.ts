// Durar Mail's addresses, and what the WebView may do. No I/O: tested on its own.
//
// The contract with the Mail block (ceopanel integrations/frappe/mail/src/39-phone.js):
//  - /mail#open=<accountId>/<folder>/<uid>, each part URI-encoded and the uid a positive
//    whole number, opens that message (a mail notification's link);
//  - the page posts the app JSON messages: durar-mail-unread {count}, durar-mail-depth
//    {depth} (open levels, for Android's Back), durar-mail-file {url, name} (an attachment
//    to open in the phone's viewer), durar-mail-ready, durar-mail-error {message} and
//    durar-mail-close (leave Mail), durar-mail-chat {user, call} (a contact card's Chat or
//    Call: open that person's chat in Messenger). The app's own injected script adds
//    durar-mail-guest (ERP showed the page signed out).

export const MAIL_ORIGIN = 'https://dmgroup.frappe.cloud';
export const MAIL_URL = `${MAIL_ORIGIN}/mail`;
export const PANEL_ORIGIN = 'https://panel.durar.ai';
// The panel's file routes: attachments and the .eml (parts), a contacts export, an upload's preview.
// Its link-check page (/api/mail/v1/link) is a web page: it opens outside like any link.
const FILE_PATHS = /^\/api\/mail\/v1\/(parts|export|files)\/?$/;

export type MailTarget = {accountId: string; folder: string; uid: number};

const goodUid = (uid: number) => Number.isSafeInteger(uid) && uid > 0 && uid < 1e10;

export function mailLinkUrl(t: MailTarget): string | null {
  if (!t.accountId || !t.folder || !goodUid(t.uid)) return null;
  return `${MAIL_URL}#open=${encodeURIComponent(t.accountId)}/${encodeURIComponent(t.folder)}/${t.uid}`;
}

// A notification's data: {kind: "mail", accountId, folder, uid}.
export function mailLinkFromPush(data: any): MailTarget | null {
  if (!data || data.kind !== 'mail') return null;
  const {accountId, folder} = data;
  const uid = typeof data.uid === 'string' && /^\d{1,10}$/.test(data.uid) ? Number(data.uid) : data.uid;
  if (typeof accountId !== 'string' || !accountId || typeof folder !== 'string' || !folder) return null;
  if (typeof uid !== 'number' || !goodUid(uid)) return null;
  return {accountId, folder, uid};
}

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

// allow: load it in Mail · login: ERP's sign-in page (the session ended) · file: open in the
// phone's own viewer · outside: the browser, mail or phone app · block: never.
export type NavDecision = 'allow' | 'login' | 'file' | 'outside' | 'block';
export function navDecision(url: string, topFrame: boolean): NavDecision {
  const u = String(url || '');
  if (/^about:(blank|srcdoc)$/.test(u)) return 'allow';
  const parsed = parse(u);
  if (!parsed) return 'block';
  const web = parsed.protocol === 'https:' || parsed.protocol === 'http:';
  // The page's own frames (message bodies, print): the block decides what they load.
  if (!topFrame) return web || parsed.protocol === 'blob:' ? 'allow' : 'block';
  if (parsed.protocol === 'mailto:' || parsed.protocol === 'tel:') return 'outside';
  if (!web) return 'block';
  if (parsed.origin === MAIL_ORIGIN) return /^\/login\/?$/.test(parsed.pathname) ? 'login' : 'allow';
  if (parsed.origin === PANEL_ORIGIN && FILE_PATHS.test(parsed.pathname)) return 'file';
  return 'outside';
}

export type MailMessage =
  | {type: 'unread'; count: number}
  | {type: 'depth'; depth: number}
  | {type: 'file'; url: string; name: string}
  | {type: 'ready'}
  | {type: 'close'}
  | {type: 'guest'}
  | {type: 'error'; message: string}
  | {type: 'chat'; user: string; call: 'voice' | 'video' | null};

// An ERP user id as the Mail block checks it (47b-people.js): no spaces, quotes or angle brackets.
const ERP_USER = /^[^\s<>"'`]{1,140}$/;

const whole = (n: unknown, max: number) =>
  typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(0, Math.floor(n))) : null;
// The last part of a name, without path separators or control characters.
const fileName = (name: unknown) =>
  String(name ?? '')
    .split(/[\\/]/)
    .pop()!
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f]/g, '')
    .slice(0, 150);

export function parseMailMessage(raw: string): MailMessage | null {
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  switch (data.type) {
    case 'durar-mail-unread': {
      const count = whole(data.count, 99_999);
      return count === null ? null : {type: 'unread', count};
    }
    case 'durar-mail-depth': {
      const depth = whole(data.depth, 20);
      return depth === null ? null : {type: 'depth', depth};
    }
    case 'durar-mail-file': {
      const url = String(data.url ?? '');
      return navDecision(url, true) === 'file' ? {type: 'file', url, name: fileName(data.name)} : null;
    }
    case 'durar-mail-ready':
      return {type: 'ready'};
    case 'durar-mail-close':
      return {type: 'close'};
    case 'durar-mail-guest':
      return {type: 'guest'};
    case 'durar-mail-error':
      return {type: 'error', message: String(data.message ?? '').slice(0, 300)};
    case 'durar-mail-chat': {
      if (typeof data.user !== 'string' || !ERP_USER.test(data.user)) return null;
      const call = data.call === 'voice' || data.call === 'video' ? data.call : null;
      return {type: 'chat', user: data.user, call};
    }
    default:
      return null;
  }
}
