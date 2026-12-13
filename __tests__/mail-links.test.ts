import {
  MAIL_URL,
  mailLinkFromPush,
  mailLinkUrl,
  navDecision,
  parseMailMessage,
} from '../src/mail/mailLinks';

describe('Durar Mail links: a mail notification opens its message', () => {
  it('the page and the message link (each part URI-encoded, the uid a positive whole number)', () => {
    expect(MAIL_URL).toBe('https://dmgroup.frappe.cloud/mail');
    expect(mailLinkUrl({accountId: '5b0c-1', folder: 'INBOX', uid: 42})).toBe('https://dmgroup.frappe.cloud/mail#open=5b0c-1/INBOX/42');
    expect(mailLinkUrl({accountId: 'a/b', folder: 'INBOX.مشاريع', uid: 7})).toBe(
      `https://dmgroup.frappe.cloud/mail#open=a%2Fb/${encodeURIComponent('INBOX.مشاريع')}/7`,
    );
    for (const uid of [0, -1, 1.5, NaN, 1e11]) expect(mailLinkUrl({accountId: 'a', folder: 'INBOX', uid})).toBeNull();
    expect(mailLinkUrl({accountId: '', folder: 'INBOX', uid: 1})).toBeNull();
    expect(mailLinkUrl({accountId: 'a', folder: '', uid: 1})).toBeNull();
  });

  it('a push is a mail push only with kind "mail" and a whole message address; the uid may come as text', () => {
    expect(mailLinkFromPush({kind: 'mail', accountId: 'acc', folder: 'INBOX', uid: '120'})).toEqual({accountId: 'acc', folder: 'INBOX', uid: 120});
    expect(mailLinkFromPush({kind: 'mail', accountId: 'acc', folder: 'INBOX', uid: 9})).toEqual({accountId: 'acc', folder: 'INBOX', uid: 9});
    for (const data of [
      null,
      {},
      {kind: 'chat', accountId: 'acc', folder: 'INBOX', uid: 1},
      {kind: 'mail', folder: 'INBOX', uid: 1},
      {kind: 'mail', accountId: 'acc', uid: 1},
      {kind: 'mail', accountId: 'acc', folder: 'INBOX', uid: 'x1'},
      {kind: 'mail', accountId: 'acc', folder: 'INBOX', uid: 0},
      {kind: 'mail', accountId: {}, folder: 'INBOX', uid: 1},
    ])
      expect(mailLinkFromPush(data)).toBeNull();
  });
});

describe('Durar Mail in the WebView: where a navigation may go', () => {
  const top = (url: string) => navDecision(url, true);
  it('ERP pages stay in Mail; its sign-in page is noticed', () => {
    expect(top('https://dmgroup.frappe.cloud/mail')).toBe('allow');
    expect(top('https://dmgroup.frappe.cloud/mail#open=a/INBOX/1')).toBe('allow');
    expect(top('https://dmgroup.frappe.cloud/login?redirect-to=/mail')).toBe('login');
    expect(top('https://dmgroup.frappe.cloud/login')).toBe('login');
    expect(top('about:blank')).toBe('allow');
  });
  it("an attachment or the message's .eml from the panel opens in the phone's own viewer", () => {
    expect(top('https://panel.durar.ai/api/mail/v1/parts?t=abc')).toBe('file');
    expect(top('https://panel.durar.ai/api/mail/v1/export?t=1')).toBe('file');
    expect(top('https://panel.durar.ai/api/mail/v1/files?t=1')).toBe('file');
    expect(top('https://panel.durar.ai/api/mail/v1/link?t=1')).toBe('outside');
    expect(top('https://panel.durar.ai/api/mail/v1/parts/../secret')).toBe('outside');
    expect(top('https://panel.durar.ai/messenger')).toBe('outside');
  });
  it('other links open outside the app; anything that is not a web, mail or phone link is refused', () => {
    expect(top('https://example.com/report')).toBe('outside');
    expect(top('http://example.com/')).toBe('outside');
    expect(top('mailto:omar@dmgroupksa.com')).toBe('outside');
    expect(top('tel:+966500000000')).toBe('outside');
    expect(top('https://dmgroup.frappe.cloud.evil.com/mail')).toBe('outside');
    for (const url of ['javascript:alert(1)', 'intent://x#Intent;end', 'file:///etc/hosts', 'content://x', 'data:text/html,hi', ''])
      expect(top(url)).toBe('block');
  });
  it("inside the page's own frames (message bodies, print) nothing is changed", () => {
    expect(navDecision('about:srcdoc', false)).toBe('allow');
    expect(navDecision('https://panel.durar.ai/api/mail/v1/image?t=1', false)).toBe('allow');
    expect(navDecision('javascript:alert(1)', false)).toBe('block');
  });
});

describe("Durar Mail's messages to the app", () => {
  const m = (value: unknown) => parseMailMessage(JSON.stringify(value));
  it('unread, depth, file, ready, error, close and guest; nothing else', () => {
    expect(m({type: 'durar-mail-unread', count: 7})).toEqual({type: 'unread', count: 7});
    expect(m({type: 'durar-mail-unread', count: -3})).toEqual({type: 'unread', count: 0});
    expect(m({type: 'durar-mail-unread', count: 12.7})).toEqual({type: 'unread', count: 12});
    expect(m({type: 'durar-mail-unread', count: 'many'})).toBeNull();
    expect(m({type: 'durar-mail-depth', depth: 2})).toEqual({type: 'depth', depth: 2});
    expect(m({type: 'durar-mail-depth', depth: 99})).toEqual({type: 'depth', depth: 20});
    expect(m({type: 'durar-mail-file', url: 'https://panel.durar.ai/api/mail/v1/parts?t=1', name: 'Q4.pdf'})).toEqual({
      type: 'file',
      url: 'https://panel.durar.ai/api/mail/v1/parts?t=1',
      name: 'Q4.pdf',
    });
    expect(m({type: 'durar-mail-file', url: 'https://evil.example/x', name: 'x'})).toBeNull();
    expect(m({type: 'durar-mail-file', url: 'https://panel.durar.ai/api/mail/v1/parts?t=1', name: '../../a/b.pdf'})).toEqual({
      type: 'file',
      url: 'https://panel.durar.ai/api/mail/v1/parts?t=1',
      name: 'b.pdf',
    });
    expect(m({type: 'durar-mail-ready'})).toEqual({type: 'ready'});
    expect(m({type: 'durar-mail-close'})).toEqual({type: 'close'});
    expect(m({type: 'durar-mail-guest'})).toEqual({type: 'guest'});
    expect(m({type: 'durar-mail-error', message: 'x'.repeat(500)})).toEqual({type: 'error', message: 'x'.repeat(300)});
    expect(m({type: 'ceo-ready'})).toBeNull();
    expect(parseMailMessage('not json')).toBeNull();
    expect(parseMailMessage('null')).toBeNull();
  });
  it("chat: a contact card's Chat or Call names an ERP user; anything odd is dropped", () => {
    expect(m({type: 'durar-mail-chat', user: 'omar@dmgroupksa.com', call: null})).toEqual({type: 'chat', user: 'omar@dmgroupksa.com', call: null});
    expect(m({type: 'durar-mail-chat', user: 'omar@dmgroupksa.com', call: 'video'})).toEqual({type: 'chat', user: 'omar@dmgroupksa.com', call: 'video'});
    expect(m({type: 'durar-mail-chat', user: 'omar@dmgroupksa.com', call: 'fax'})).toEqual({type: 'chat', user: 'omar@dmgroupksa.com', call: null});
    expect(m({type: 'durar-mail-chat', user: ''})).toBeNull();
    expect(m({type: 'durar-mail-chat', user: 'a b'})).toBeNull();
    expect(m({type: 'durar-mail-chat', user: '<script>'})).toBeNull();
    expect(m({type: 'durar-mail-chat', user: 'x'.repeat(141)})).toBeNull();
    expect(m({type: 'durar-mail-chat', user: 7})).toBeNull();
  });
});
