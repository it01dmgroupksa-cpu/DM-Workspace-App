# CEO Command Centre screen Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A sidebar page "CEO Command Centre", for info@ and ceo@ only, that shows the live ERP dashboard full screen and phone-optimised, without department tabs.

**Architecture:** A WebView loads `/app/ceo-command-centre` with the app's ERP cookies. A plain-JS script (a string, injected before and after load) strips the desk chrome, injects phone CSS into the block's shadow root, hides department tabs and routes `window.open` into the same view. The sidebar item is gated by a pure function on `employeeDetails.user_id`.

**Tech Stack:** React Native (Expo, runtime 2), react-native-webview, jest-expo; Playwright (scratch harness only) for layout checks against the block's fixture data.

**Spec:** docs/superpowers/specs/2026-12-06-ceo-command-centre-app-design.md

## Global Constraints
- JavaScript-only change (silent EAS update, runtimeVersion 2); no new native modules.
- Allowed accounts: the two CEO accounts, compared lower-cased and trimmed. (Since 2026-12-17 the panel lists them and sends the flag `app.ceo_command_centre`; this public repository names no accounts.)
- Tabs kept: `overview, approvals, signals, insights, fin, reports`; every other `data-tab` in `.cc-tabs` hidden.
- The ERP block, server scripts and roles are not changed.
- URL: `https://dmgroup.frappe.cloud/app/ceo-command-centre`.

## Review Focus
- ERP session ended → ERP's `/login` page appears: show a short notice above it; after sign-in ERP redirects back to the dashboard (`redirect-to`).
- The block re-renders (tab switch, refresh) → the hiding/phone CSS is still in place (style lives in the shadow root, re-added if removed; tab filter is CSS, so new buttons are covered).
- Department rows on Overview (`.cc-mx-r`) → visible, not tappable.
- `window.open` for ERP documents → opens in the same view; header back returns to the dashboard.
- Narrow phones (360 px) → no horizontal scroll on any kept tab.

---

### Task 1: Visibility rule and injected script

**Files:**
- Create: `src/ceo/ceoCommandCentre.ts`
- Test: `src/ceo/__tests__/ceoCommandCentre.test.ts`

**Interfaces:**
- Produces: `CEO_URL: string`, `KEEP_TABS: readonly string[]`, `canSeeCEO(userId?: string | null): boolean`, `ceoInjection(): string` (a self-contained IIFE string ending in `true;`), `isLoginUrl(url: string): boolean`.

- [ ] Tests: `canSeeCEO` true for both accounts in any case/with spaces, false for others/empty/undefined; `ceoInjection()` contains every KEEP_TABS key and `#ceo-command-center`, and evaluates without throwing in the jest environment; `isLoginUrl` true for `/login?redirect-to=...`, false for `/app/ceo-command-centre`.
- [ ] Implement; run `npx jest -w 1 src/ceo`; commit.

### Task 2: Screen and sidebar item

**Files:**
- Create: `src/components/CEOCommandCentreScreen.tsx`
- Modify: `App.tsx` (`Flags.showCEO`, `pagesFor` item above Web View), `src/components/icons.js` (`DashboardIcon`)

**Interfaces:**
- Consumes: Task 1 exports.
- Screen: WebView props as `DMWebViewScreen` (shared cookies, dom storage, https only); `injectedJavaScriptBeforeContentLoaded` + `injectedJavaScript` = `ceoInjection()`; `onOpenWindow` → load the URL in place; header right buttons (back when `canGoBack`, reload) via `navigation.setOptions`; login notice when `isLoginUrl`.

- [ ] Implement; `npx tsc --noEmit -p .` and `npx jest -w 1` pass; commit.

### Task 3: Phone layout tuning (scratch harness)

- [ ] Render the live block with the ERPhtmlblocks fixture at 390×844 and 360×780 (touch, dpr 2), inside a fake desk shell, apply `ceoInjection()`; screenshot each kept tab; assert no department tabs and no horizontal overflow.
- [ ] Adjust the phone CSS in `ceoInjection()` until screenshots read well; commit.

### Task 4: Ship
- [ ] PR; check `eas update:list` live commit is in HEAD; iOS silent update (`--platform ios`), with the low-RAM Metro settings.
