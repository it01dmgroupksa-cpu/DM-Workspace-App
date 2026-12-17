import {CEO_URL, KEEP_TABS, canSeeCEO, ceoInjection, isLoginUrl} from '../ceoCommandCentre';

describe('canSeeCEO', () => {
  it('shows the page to the two CEO accounts, in any case and with stray spaces', () => {
    expect(canSeeCEO('info@dmgroupksa.com')).toBe(true);
    expect(canSeeCEO('CEO@DMGroupKSA.com ')).toBe(true);
  });
  it('hides it from everyone else and when no user is known', () => {
    for (const user of ['it.01dmgroupksa@gmail.com', 'ceo@dmgroupksa.com.evil', 'info@dmgroupksa', '', null, undefined])
      expect(canSeeCEO(user)).toBe(false);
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
  it('keeps exactly the six tabs and hides the rest', () => {
    expect(KEEP_TABS).toEqual(['overview', 'approvals', 'signals', 'insights', 'fin', 'reports']);
    for (const tab of KEEP_TABS) expect(code).toContain(`:not([data-tab=\\"${tab}\\"])`);
    expect(code).toContain('#ceo-command-center');
  });
  it('is valid JavaScript that ends with true (what the WebView expects)', () => {
    // eslint-disable-next-line no-new-func -- only parses the script
    expect(() => new Function(code)).not.toThrow();
    expect(code.trim().endsWith('true;')).toBe(true);
  });
});
