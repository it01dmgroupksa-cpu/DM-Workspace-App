# CEO Command Centre in the app — design (short)

## Intent
The CEO wants the ERP "CEO Command Centre" dashboard on the phone, inside the
app after sign-in, from the sidebar, and comfortable to use on a phone screen.
It must be the same dashboard as in ERP, not a lookalike.

## Goals
- A sidebar item "CEO Command Centre", visible only when the signed-in user
  (`employeeDetails.user_id`) is one of the two CEO accounts (case-insensitive).
  Since 2026-12-17 the panel decides this and sends the flag `app.ceo_command_centre`
  in Messenger's bootstrap (src/flags); the accounts are not listed in this public repository.
- Shows the whole dashboard (Overview, Approvals, Signals and the CEO-only
  Management Insights, BS - P&L compare, Reports), including approve/reject,
  drill-downs and the date/company filters.
- Department tabs are not shown.
- Comfortable on a phone: no ERP navbar/sidebar, nothing zoomed or cut off,
  touch targets as in the block's own phone layout.
- Ships as a silent EAS update (JavaScript only, runtime 2).

## Non-goals
- No native rebuild of the dashboard.
- No change to the ERP block, its server scripts or its roles (another session
  is editing the block).

## Anti-goals
- The phone version drifting from ERP's (that is why it is not rebuilt).
- Hiding the item being mistaken for security: ERP's workspace and API role
  checks remain the guard.

## Approaches
- **A. Live ERP dashboard in a WebView (picked).** Load
  `https://dmgroup.frappe.cloud/app/ceo-command-centre` (the visible workspace,
  which holds only the block "Test ceo command centre v2") with the app's
  shared ERP cookies, as the existing Web View screen does. Injected JS hides the
  desk chrome and the department tabs. Same code as ERP, so ERP edits reach
  phones by themselves; JS-only app change. Costs: ERP desk boots on first open
  (a few seconds; cached later); phone polish limited to what CSS can do.
- **B. Native rebuild against `ceo_command_center_api`.** Smoothest feel, but
  about 250 KB of UI to rewrite and every future change made twice; it drifts.
  Rejected.

## Design
- `src/components/CEOCommandCentreScreen` (new): a `WebView` configured like
  `DMWebViewScreen` (`sharedCookiesEnabled`, `thirdPartyCookiesEnabled`,
  `domStorageEnabled`, https only), with its own slim header: back (WebView
  history), title, reload.
- Injected JS (`injectedJavaScript` + re-run on desk route changes):
  - outside the block: hide the desk navbar, workspace sidebar, page head and
    workspace edit controls; make the page full width with no outer padding;
    set a proper viewport meta (`width=device-width, initial-scale=1`).
  - inside the block's shadow root (host `#ceo-command-center`): add a style
    that hides tabs whose `data-tab` is not one of `overview, approvals,
    signals, insights, fin, reports`; disable taps on Overview department rows
    that point to a hidden tab (they stay visible as information).
  - wait for the host and shadow root with a MutationObserver (the block
    renders after the desk boots), and re-apply on re-render.
- Sidebar: in `App.tsx` `pagesFor`, add the item behind a new flag
  `showCEO` = user is one of the two accounts; section "Company"
  (placed above Web View). Icon: a chart/dashboard icon from the existing set.
- Session: if ERP shows its login page (cookies missing/expired), the screen
  shows "Please sign in again" with the app's normal sign-in path instead of
  ERP's login form inside the screen.
- Arabic: the block already follows ERP's language/RTL; the app header uses the
  app's existing strings.

## Left to the builder
- Exact CSS selectors for the desk chrome on the current Frappe version
  (verify on the live page).
- Whether links that leave the dashboard (opening an ERP document) stay inside
  the screen with desk chrome shown, or are blocked; default: stay inside, the
  header's back button returns.
- Tests: jest for the visibility rule (two accounts, case-insensitive, others
  hidden) and for the injected script's tab filter on a fake shadow root.
