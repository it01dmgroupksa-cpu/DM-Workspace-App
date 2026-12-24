import {CEO_URL, KEEP_TABS, ceoInjection, isLoginUrl} from '../ceoCommandCentre';
import * as ceo from '../ceoCommandCentre';

describe('who sees the page', () => {
  it('is the panel\'s flag, not a list of accounts in this public repository', () => {
    expect(Object.keys(ceo)).not.toContain('canSeeCEO');
  });
});

describe('isLoginUrl', () => {
  it("recognises ERP's sign-in page", () => {
    expect(isLoginUrl('https://dmgroup.frappe.cloud/login?redirect-to=%2Fapp%2Fceo-command-centre')).toBe(true);
    expect(isLoginUrl('https://dmgroup.frappe.cloud/login')).toBe(true);
    expect(isLoginUrl('https://dmgroup.frappe.cloud/login#login')).toBe(true);
  });
  it('does not mistake the dashboard or other pages for it', () => {
    expect(isLoginUrl(CEO_URL)).toBe(false);
    expect(isLoginUrl('https://dmgroup.frappe.cloud/app/login-log')).toBe(false);
    expect(isLoginUrl('https://dmgroup.frappe.cloud/loginx')).toBe(false);
  });
});

describe('ceoInjection', () => {
  const code = ceoInjection();
  it('keeps exactly the seven tabs and hides the rest', () => {
    expect(KEEP_TABS).toEqual(['overview', 'approvals', 'signals', 'insights', 'fin', 'reports', 'csdprices']);
    for (const tab of KEEP_TABS) expect(code).toContain(`:not([data-tab=\\"${tab}\\"])`);
    expect(code).toContain('#ceo-command-center');
  });
  it('is valid JavaScript that ends with true (what the WebView expects)', () => {
    // eslint-disable-next-line no-new-func -- only parses the script
    expect(() => new Function(code)).not.toThrow();
    expect(code.trim().endsWith('true;')).toBe(true);
  });
});
