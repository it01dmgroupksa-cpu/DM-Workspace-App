// The CEO Command Centre page: the live ERP dashboard (Custom HTML Block "Test ceo command
// centre v2" on the workspace "CEO Command Centre"), shown full screen in a WebView for the
// two CEO accounts. The block itself is not changed: the script below hides ERP's desk
// chrome around it, hides the department tabs and adds phone layout fixes inside the block.

export const CEO_URL = 'https://dmgroup.frappe.cloud/app/ceo-command-centre';
const CEO_PATH = '/app/ceo-command-centre';

// Only these two ERP users see the page in the sidebar. ERP's own role checks still guard
// the data: this only keeps the sidebar tidy.
const CEO_USERS = ['info@dmgroupksa.com', 'ceo@dmgroupksa.com'];
export const canSeeCEO = (userId?: string | null) =>
  !!userId && CEO_USERS.includes(String(userId).trim().toLowerCase());

// The tabs kept on the phone; every other tab (the departments) is hidden.
export const KEEP_TABS = ['overview', 'approvals', 'signals', 'insights', 'fin', 'reports', 'csdprices'] as const;

// ERP shows its sign-in page when the session has ended (it returns to the dashboard after).
export const isLoginUrl = (url: string) => /^https?:\/\/[^/]+\/login(?:[?#/]|$)/i.test(url || '');

// Around the block, only on the dashboard's route (an ERP document opened from it keeps
// ERP's own toolbar): no navbar, page title bar, sidebar, editor toolbar or block heading,
// and no outer padding, so the dashboard has the whole screen.
const DESK_CSS = `
html.ceo-app header.navbar, html.ceo-app .navbar, html.ceo-app .page-head, html.ceo-app .layout-side-section,
html.ceo-app .desk-sidebar, html.ceo-app .ce-toolbar, html.ceo-app .ce-settings, html.ceo-app .custom-block-widget .widget-head,
html.ceo-app .web-footer, html.ceo-app .page-footer { display: none !important; }
html.ceo-app body { padding-top: 0 !important; overflow-x: hidden !important; }
html.ceo-app .main-section, html.ceo-app .page-container, html.ceo-app .page-body, html.ceo-app .page-wrapper,
html.ceo-app .page-content, html.ceo-app .layout-main, html.ceo-app .layout-main-section-wrapper,
html.ceo-app .layout-main-section, html.ceo-app .page-body > .container, html.ceo-app .container,
html.ceo-app .codex-editor, html.ceo-app .codex-editor__redactor, html.ceo-app .ce-block, html.ceo-app .ce-block__content,
html.ceo-app .widget.custom-block-widget, html.ceo-app .widget-body, html.ceo-app .workspace-skeleton {
  max-width: none !important; width: 100% !important; margin: 0 !important; padding-left: 0 !important;
  padding-right: 0 !important; border: 0 !important; box-shadow: none !important; }
html.ceo-app .layout-main-section, html.ceo-app .page-content { padding-top: 0 !important; }
html.ceo-app .codex-editor__redactor { padding-bottom: 0 !important; }
html.ceo-app .widget.custom-block-widget { background: transparent !important; min-height: 0 !important; }
`;

// Inside the block's shadow root. Department tabs hidden; the Overview's department rows
// stay as information but no longer open a (hidden) department tab. Phone layout fixes.
const keepSelector = KEEP_TABS.map(k => `:not([data-tab="${k}"])`).join('');
const BLOCK_CSS = `
.cc-tabs [data-tab]${keepSelector} { display: none !important; }
.cc-mx-r { pointer-events: none !important; }
@media (max-width: 640px) {
  :host, .cc { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
  .cc { max-width: 100vw; overflow-x: hidden; padding: 6px 4px calc(10px + env(safe-area-inset-bottom)); border-radius: 0; }
  /* The app's header already says "CEO Command Centre": keep only the "Updated" line. */
  .cc .cc-top-t h2 { display: none; }
  .cc .cc-top { padding: 8px; padding-inline-start: 10px; }
  /* Less padding where panels sit inside the sheet: more width for figures and tables. */
  .cc .cc-sheet { padding: 8px; gap: 8px; }
  .cc .cc-view { gap: 8px; }
  .cc .cc-panel { padding: 12px; }
  /* Tile subtitles: two lines instead of one cut short. */
  .cc .cc-kpi-s { -webkit-line-clamp: 2; }
  /* BS - P&L compare: its filters two to a row, so the figures start on the first screen. */
  .cc .fx-filters, .cc .fx-filters-5, .cc .fx-filters-7 { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; gap: 8px; }
  /* Approval cards without a bulk checkbox: no empty checkbox column. */
  .cc .ap-card:not(:has(.ap-check input)) { grid-template-columns: minmax(0, 1fr); padding: 12px; }
  .cc .ap-card:not(:has(.ap-check input)) > .ap-check { display: none; }
}
`;

// The script given to the WebView (before and after the page loads; it runs once and then
// keeps itself applied). Plain ES5 in a string: Hermes keeps no function source to send.
export function ceoInjection(): string {
  const config = JSON.stringify({
    path: CEO_PATH,
    keep: KEEP_TABS,
    desk: DESK_CSS,
    block: BLOCK_CSS,
  });
  return `(function () {
  if (window.__ceoApp) { window.__ceoApp(); return; }
  var C = ${config};
  function onDashboard() { return location.pathname.replace(/\\/+$/, '') === C.path; }
  function addStyle(parent, id, css) {
    if (!parent || parent.querySelector('#' + id)) return;
    var s = document.createElement('style'); s.id = id; s.textContent = css; parent.appendChild(s);
  }
  function viewport() {
    var m = document.querySelector('meta[name=viewport]');
    if (!m && document.head) { m = document.createElement('meta'); m.name = 'viewport'; document.head.appendChild(m); }
    if (m) m.setAttribute('content', 'width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover');
  }
  var root = null;
  function findRoot() {
    if (root && root.host && root.host.isConnected) return root;
    root = null;
    var all = document.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) {
      var sr = all[i].shadowRoot;
      if (sr && sr.querySelector('#ceo-command-center')) { root = sr; watchRoot(sr); break; }
    }
    return root;
  }
  function watchRoot(sr) {
    try { new MutationObserver(applyBlock).observe(sr, { childList: true }); } catch (e) {}
  }
  function applyBlock() {
    var sr = findRoot(); if (!sr) return;
    addStyle(sr, 'ceo-app-block', C.block);
    if (!window.__ceoReady && window.ReactNativeWebView) { window.__ceoReady = 1; window.ReactNativeWebView.postMessage('ceo-ready'); }
    var on = sr.querySelector('.cc-tabs [aria-selected="true"]');
    if (on && C.keep.indexOf(on.getAttribute('data-tab')) < 0) {
      var ov = sr.querySelector('.cc-tabs [data-tab="overview"]'); if (ov) ov.click();
    }
  }
  function apply() {
    var html = document.documentElement; if (!html) return;
    if (onDashboard()) html.classList.add('ceo-app'); else html.classList.remove('ceo-app');
    addStyle(document.head || html, 'ceo-app-desk', C.desk);
    viewport();
    if (onDashboard()) applyBlock();
  }
  // Links that would open a new tab open here instead (a WebView has no tabs); ERP pages
  // through ERP's own router, so the desk doesn't load again.
  function go(url) {
    try {
      var u = new URL(url, location.href);
      if (u.origin === location.origin && u.pathname.indexOf('/app') === 0 && window.frappe && frappe.router && frappe.router.push_state) {
        frappe.router.push_state(u.pathname + u.search + u.hash); return;
      }
      location.href = u.href;
    } catch (e) {}
  }
  window.open = function (url) { if (url) go(url); return null; };
  document.addEventListener('click', function (e) {
    var path = e.composedPath ? e.composedPath() : [];
    for (var i = 0; i < path.length; i++) {
      var a = path[i];
      if (a && a.tagName === 'A' && a.getAttribute('target') === '_blank' && a.href) { e.preventDefault(); go(a.href); return; }
    }
  }, true);
  var pending = 0;
  function soon() { if (pending) return; pending = setTimeout(function () { pending = 0; apply(); }, 60); }
  ['pushState', 'replaceState'].forEach(function (k) {
    var orig = history[k];
    history[k] = function () { var r = orig.apply(this, arguments); soon(); return r; };
  });
  window.addEventListener('popstate', soon);
  function observe() {
    if (!document.body) return setTimeout(observe, 50);
    try { new MutationObserver(soon).observe(document.body, { childList: true, subtree: true }); } catch (e) {}
    apply();
  }
  window.__ceoApp = apply;
  apply();
  observe();
  // The block draws inside its shadow root, which the observer above can't see: check once
  // a second too (cheap once the root is known).
  setInterval(function () { if (onDashboard()) applyBlock(); }, 1000);
})();
true;`;
}
