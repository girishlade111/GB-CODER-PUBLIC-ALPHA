# GB Coder: Phase 12-FOLLOWUP Report

**Interactive Live Capture Acceptance & Privacy Verification**

- **Date:** 2026-12-27
- **Branch:** `main`
- **Starting HEAD:** `f6bf9d92` (`f6bf9d9274f1791a81831a44822bd9f1bd71cd1e`)
- **Build Timestamp:** `2026-12-27T15:19:55.430Z` (`106,864 ms`, status `SUCCESS`, total `dist/` `68,973,945` B)
- **Node.js / npm:** `v26.4.0` / `11.17.0`
- **Chromium (Playwright):** `151.0.7922.34` (headless)
- **Desktop Google Chrome (host):** `159.0.8154.113`
- **Scope:** Phase 12-FOLLOWUP audit, privacy/tab-identity hardening, live capture acceptance prep (`VR-03`, `VR-18`), and recurring `qa-fix-05-verify.mjs` accessibility flake remediation. Phase 13 was NOT started.

---

## 1. Repository Baseline

- Branch `main`, starting HEAD `f6bf9d92` (Phase 12 QA audit docs & bug register).
- Previous reported baseline (build commit `c760bc6c`):
  - Original 48-feature matrix: `44/48 = 91.7%` verified, `1` partial (`F-CORE-04`), `3` blocked, `0` broken.
  - Expanded 50-feature matrix: `45/50 = 90.0%` verified, `2` partial (`F-CORE-04`, `F-P12-01`), `3` blocked, `0` broken.
  - `F-P12-01`: `PARTIALLY WORKING`; `F-P12-02`: `VERIFIED WORKING`.
- Strict owner local-development policy preserved: strict CSP (`worker-src 'self' blob:`), COOP (`same-origin`), COEP (`require-corp`), opaque iframe `sandbox="allow-scripts"` (no `allow-same-origin`), zero screenshot backend/proxy/daemon, zero dependency overrides, zero commits/pushes/deploys.

---

## 2. Actual Browser Capability Verification

Live probe executed on `http://127.0.0.1` under `COOP: same-origin` + `COEP: require-corp` in Playwright Chromium `151.0.7922.34` (saved in [capability-probe.json](evidence/phase12-followup/capability-probe.json)):

| API / Requirement | Chromium 151 Probe | Official Support Status |
| --- | --- | --- |
| `window.isSecureContext` | `true` | Required (`https://` or `localhost`) |
| `window.crossOriginIsolated` | `true` | Present via COOP/COEP |
| `navigator.mediaDevices.getDisplayMedia` | `true` | Chrome/Edge desktop, Firefox, Safari (picker requires user gesture) |
| `CropTarget.fromElement` (Region Capture) | `true` | Chromium desktop only (104+); no Firefox/Safari |
| `BrowserCaptureMediaStreamTrack.prototype.cropTo` | `true` | Lives on `BrowserCaptureMediaStreamTrack.prototype` (`MediaStreamTrack.prototype.cropTo` is `undefined`) |
| `RestrictionTarget.fromElement` (Element Capture) | `true` | Chromium desktop only (132+); requires stacking context; excludes occluding modals/overlays |
| `BrowserCaptureMediaStreamTrack.prototype.restrictTo` | `true` | Lives on `BrowserCaptureMediaStreamTrack.prototype` (`MediaStreamTrack.prototype.restrictTo` is `undefined`) |
| `navigator.mediaDevices.setCaptureHandleConfig` | `true` | Chromium desktop only (102+); top-level main frame, secure context |
| `MediaStreamTrack.prototype.getCaptureHandle` | `true` | Chromium desktop only (102+) |
| Direct opaque iframe DOM read | `false` (by design) | Blocked by `sandbox="allow-scripts"` without `allow-same-origin` |

Important API note verified via `Permissions-Policy` in `vercel.json`: `display-capture` is NOT restricted (defaults to `self`). `camera=(), microphone=(self), geolocation=()` remain unchanged.

---

## 3. Current Tab Identity Verification

### Defects Found in Previous Phase 12 Code (`GB-QA-030`)

1. **Unverified `display-media-cropped` fallback allowed capturing unrelated browser tabs:**
   When `track.cropTo(target)` rejected (which W3C Region Capture specifically mandates when the user selects a **different tab**, window, or monitor), the `catch` block silently fell back to `source = 'display-media-cropped'`.
2. **Fail-open `displaySurface` check:**
   `if (settings?.displaySurface && settings.displaySurface !== 'browser')` accepted streams whenever `settings?.displaySurface` was `undefined` and accepted ANY other browser tab because `displaySurface === 'browser'` does not prove current-tab identity.
3. **Missing Capture Handle & `surfaceSwitching`/`monitorTypeSurfaces` hardening:**
   No `setCaptureHandleConfig` / `getCaptureHandle` / `capturehandlechange` verification existed to reject even another open GB Coder tab or terminate immediately if the user switched surfaces.
4. **Missing `window.isSecureContext` and `BrowserCaptureMediaStreamTrack.prototype.cropTo` capability checks.**
5. **Fallback coordinate mapping ignored DPR/zoom/scrollbars:**
   `scaleX = vidW / Math.max(1, window.innerWidth)` did not safely account for browser zoom, visualViewport offsets, or scrollbars.

### Remediation Applied (`visualCaptureService.ts`, `visualRegressionTypes.ts`, `VisualRegressionBoardModal.tsx`)

- **Disabled the unverified `display-media-cropped` fallback completely** — fails closed immediately, stops all tracks, and retains **Imported Image** mode as the safe fallback.
- Added **`window.isSecureContext`** check and exact **`BrowserCaptureMediaStreamTrack.prototype.cropTo` / `restrictTo`** checks in `detectVisualCaptureCapabilities()`.
- Added **`safeLiveCaptureAvailable = hasElementCapture || hasRegionCapture`**. Browsers exposing `getDisplayMedia` without Element Capture or Region Capture now display `IMPORT ONLY` and disable live/auto capture buttons (`VR-15B PASS`).
- Added **Element Capture (`RestrictionTarget.fromElement` + `track.restrictTo`)** as primary verified capture path (excludes occluding modals/overlays and enforces same-tab identity). Added CSS `isolate` stacking context on preview iframes in `WorkbenchLivePreview.tsx`.
- Retained **Region Capture (`CropTarget.fromElement` + `track.cropTo`)** as secondary verified capture path (also enforces same-tab identity in Chromium). When Region Capture is used for single-shot or auto capture, the modal backdrop is briefly hidden (`visibility: hidden` for 2 `requestAnimationFrame`s) and restored in `finally` so modal chrome does not contaminate preview pixels (`GB-QA-031`).
- Added per-document **CSPRNG Capture Handle** (`setCaptureHandleConfig` bound to `permittedOrigins: [window.location.origin]`, `exposeOrigin: true`), checked before/after frame grab and on `capturehandlechange` so switching tabs terminates the session immediately.
- Added top-level `DisplayMediaStreamOptions` hints: `preferCurrentTab: true`, `selfBrowserSurface: 'include'`, `surfaceSwitching: 'exclude'`, `monitorTypeSurfaces: 'exclude'`.
- Added pre-prompt connected/visible element checks (`width >= 10 && height >= 10`), preview resize rejection (`> 2 px` drift during frame grab), and `activeScenarioIdRef` + `captureEpochRef` stale-frame guards.

---

## 4. Capture Privacy Assessment

- Unrelated windows/monitors: **rejected and tracks stopped immediately** (`VR-WRONG-SURFACE`, `CAP-C5`).
- Foreign browser tabs (including another GB Coder tab or foreign origin): **rejected and tracks stopped immediately; zero fallback** (`VR-FAIL-CLOSED`, `CAP-C6`, `CAP-C7`).
- Mid-session surface switch via `capturehandlechange`: **session terminated immediately, tracks stopped** (`CAP-C8`).
- Missing `displaySurface` without verified `restrictTo`/`cropTo`: **fails closed** (`CAP-C9`).
- Uncropped full-screen frames: **never persisted or logged**.
- `sandbox="allow-scripts"` without `allow-same-origin`: **preserved intact**.
- Remote screenshot uploads/daemons/proxies: **none**.

---

## 5. VR-03 Actual Live Capture Result

- **Status:** **`BLOCKED`** (automation environment / browser permission constraint).
- **Root Cause Category:** Browser permission + automation environment. Unattended agent execution cannot interact with the OS/browser `getDisplayMedia` picker dialog, and per Section 2 safety policy we must NOT bypass, suppress, simulate, or automate approval of permission dialogs, nor treat synthetic/mock streams as evidence of `VR-03`.
- **Implementation Fixes Completed Before Manual Run:**
  - `GB-QA-030` (fail-closed tab identity + Capture Handle + disable unverified tab-crop fallback).
  - `GB-QA-031` (Element Capture with `isolate` stacking context + Region Capture temporary modal hide so `VisualRegressionBoardModal` does not occlude captured preview pixels).
- **Ready-to-Run Interactive Acceptance Harness:** `scripts/manual-live-capture-qa.mjs` (`node scripts/manual-live-capture-qa.mjs`). Launches headed Google Chrome `159` with only the harmless isolated `VISUAL-LIVE-QA` fixture (`#2563eb` rectangle, label, deterministic layout).
- **Owner Manual Procedure (`LIVE-01..LIVE-15`):**
  1. Run `node scripts/manual-live-capture-qa.mjs`.
  2. Click **Visual** in the preview toolbar (`LIVE-01`).
  3. Create scenario `Live Swatch Desktop` using the Desktop preset (`LIVE-02`).
  4. Click **Capture Baseline** (`LIVE-03`).
  5. Manually select **only this GB Coder test tab** in Chrome's picker (`LIVE-04`).
  6. Confirm captured image shows only the white card + blue `#2563eb` swatch with no IDE UI (`LIVE-05`, `LIVE-06`), labeled `Live Element Capture` or `Live Region Capture`.
  7. Confirm baseline saved (`LIVE-07`), capture unchanged preview (`LIVE-08`), compare -> confirm `Match` (`LIVE-09`).
  8. Edit `style.css` `#2563eb` -> `#ea580c` (`LIVE-10`), capture modified preview (`LIVE-11`), compare (`LIVE-12`), verify diff detected (`LIVE-13`) and baseline unchanged (`LIVE-14`), confirm sharing indicator stopped after single capture (`LIVE-15`).

---

## 6. VR-18 Actual Automatic Comparison Result

- **Status:** **`BLOCKED`** (depends on owner-authorized live `getDisplayMedia` session in interactive browser).
- **Real Application Defect Found & Fixed (`GB-QA-032`):**
  - `WorkbenchLivePreview.tsx` static fallback iframe (`staticFallbackDoc`, used by all plain HTML/CSS projects including `VISUAL-A` and `VISUAL-LIVE-QA`) **had NO `onLoad={onIframeLoad}` handler**. As a result, `previewRevision` stayed `0` forever and `VisualRegressionBoardModal.tsx` line 479 (`if (previewRevision <= 0) return`) would **never** trigger auto-compare on static HTML/CSS projects!
  - **Fixed:** Added `onLoad={onIframeLoad}` and `onError={onIframeError}` on `static-fallback-preview-iframe`, fixed stale `selectedScenario` / `previewMode` / `runComparison` closures in the auto-compare `useEffect`, added `autoCaptureInFlightRef` + `captureEpochRef` cancellation, fixed `handleToggleAutoCompare` so toggling checks `autoStreamActive` (not a stale `localStorage` flag), and added visible `LIVE CAPTURE ACTIVE` indicator (`vr-live-capture-indicator`).
- **Verified Defaults (`AUTO-01`):** `DEFAULT_VISUAL_SETTINGS.autoCompareEnabled === false` (`VR-U9`, `VR-19 PASS`). Auto-compare never calls `approveResultAsBaseline`.
- **Owner Manual Procedure (`AUTO-01..AUTO-18`):** Steps 8–10 of `scripts/manual-live-capture-qa.mjs`.

---

## 7. Capture Permission Outcome

- Actual interactive OS/browser permission dialog outcome: **NOT EXECUTED / BLOCKED** (requires manual owner click in headed Chrome).
- Automated negative permission/denial/cancel paths verified cleanly:
  - `NotAllowedError` / `AbortError` (`VR-14`, `CAP-C11`): clean `Capture denied` alert, zero baseline mutation.
  - Unsupported `getDisplayMedia` (`VR-15`): `IMPORT ONLY`, live capture disabled.
  - `getDisplayMedia` without Element/Region Capture (`VR-15B`, `CAP-C2`): fails closed to `IMPORT ONLY`, both live capture and auto-compare disabled.
  - Monitor/window `displaySurface` (`VR-WRONG-SURFACE`, `CAP-C5`): rejected, tracks stopped immediately.
  - Foreign browser tab (`VR-FAIL-CLOSED`, `CAP-C6`, `CAP-C7`): rejected, tracks stopped immediately, zero fallback.

---

## 8. Actual Screenshot Evidence

Saved under [docs/qa/evidence/phase12-followup/](evidence/phase12-followup/):

- [capability-probe.json](evidence/phase12-followup/capability-probe.json)
- [vr-board-1366x768-dark.png](evidence/phase12-followup/vr-board-1366x768-dark.png) (shows `ELEMENT CAPTURE` badge)
- [vr-board-390x844-dark.png](evidence/phase12-followup/vr-board-390x844-dark.png)
- [evidence-baseline.png](evidence/phase12-followup/evidence-baseline.png) (reference imported rendered iframe PNG, `340x220`)
- [evidence-current-changed.png](evidence/phase12-followup/evidence-current-changed.png) (reference imported changed iframe PNG, `340x220`)
- [evidence-diff.png](evidence/phase12-followup/evidence-diff.png) (`8,922 px` / `11.9278%` of `74,800` px)
- Live `getDisplayMedia` screenshots from `VISUAL-LIVE-QA` are **not yet recorded** (pending owner manual run).

---

## 9. Capture Lifecycle Results

- Contract tests (`scripts/phase12-followup-capture-tests.mjs`, `12/12 PASS`):
  - Track stops immediately on `stop()`, `displaySurface` rejection, `cropTo`/`restrictTo` rejection, Capture Handle mismatch, `capturehandlechange`, and 3 consecutive start/stop lifecycle iterations (`CAP-C12`).
  - Detached/hidden preview rejected before calling `getDisplayMedia` (`CAP-C10`).
- React lifecycle (`VisualRegressionBoardModal.tsx`):
  - Stops active stream and terminates comparison worker on `isOpen` -> `false`, component unmount, project switch, and guest session end (`clearGuestVisualRegression`).
  - `captureEpochRef` and `activeScenarioIdRef` prevent stale frames from committing after close, disable, or scenario/project switch.
  - Note: these contract tests verify code-level lifecycle and cleanup only, not real browser OS track teardown under live `getDisplayMedia`.

---

## 10. Baseline Approval Isolation

Reverified in `scripts/phase12-visual-board-tests.mjs` (`6/6 PASS`) and `scripts/e2e-phase12-visual-board.mjs` (`12/12 PASS`):

- `BOARD-ISOLATION-RUN-1..3`: `3/3 PASS` (`0` pageerrors). Approving `Header Desktop` updated ONLY `Header Desktop`; `Header Mobile` and `VISUAL-B` retained identical `approvedBaselineId` and `revision`.
- `VR-SOURCE-GUARD`: `VISUAL-A` `style.css` remained unchanged (`#ea580c`) after comparison and approval.

---

## 11. Accessibility Flake Investigation (`qa-fix-05-verify.mjs`)

- **Real Root Cause Identified (`GB-QA-033`) — Application Defect in `VscSelect`:**
  - `src/components/ui/vscPrimitives.tsx` stored `highlightedIndex` solely in React state (`useState`).
  - Inside `handleKeyDown`, `moveHighlight(1)` called `setHighlightedIndex(next)` asynchronously, and `Enter`/`Space` called `commitIndex(highlightedIndex)` reading the **stale** closure index `0` (`All Languages`).
  - **Deterministically reproduced** via same-tick `ArrowDown` + `Enter` probe on the prior build: returned `selectedText: 'All Languages'` with `ariaExpanded: 'false'`, `listboxCount: 0` — matching the exact historical `QA-FOLLOWUP-04B` failure (`Timeout waiting for history-language-filter HTML option`, where the listbox closed on line 319 and line 320 timed out).
- **Fix Applied:**
  - Added `highlightedIndexRef` + `updateHighlightedIndex()` helper in `VscSelect` (`src/components/ui/vscPrimitives.tsx`) so `moveHighlight`, `Enter`/`Space`, `Home`/`End`, typeahead, `onClick`, and `onMouseEnter` stay synchronously consistent.
  - Updated `scripts/qa-fix-05-verify.mjs` with deterministic `aria-expanded="true"` and `aria-activedescendant` movement waits (no force-click, no inflated timeouts).
- **Verification:**
  - Same-tick `ArrowDown` + `Enter` probe on new build: `beforeActive: ':r5:-listbox-opt-0'` -> committed **`HTML`** (`ariaExpanded: 'false'`, `listboxCount: 0`).
  - **`3/3` consecutive `scripts/qa-fix-05-verify.mjs` runs PASSED** (`EXIT=0`, `36` matrix rows, `0` pageerrors each).

---

## 12. Regression Results

| Suite | Result | Exit |
| --- | --- | --- |
| `scripts/phase12-visual-regression-tests.mjs` | `9/9 PASS` | `0` |
| `scripts/phase12-visual-board-tests.mjs` | `6/6 PASS` | `0` |
| `scripts/phase12-followup-capture-tests.mjs` | `12/12 PASS` | `0` |
| `scripts/e2e-phase12-visual-regression.mjs` | `25 PASS`, `1 BLOCKED` (`VR-03`), `0 FAIL` | `0` |
| `scripts/e2e-phase12-visual-board.mjs` | `12/12 PASS` | `0` |
| `scripts/e2e-phase05-responsive.mjs` | `9/9 PASS` | `0` |
| `scripts/e2e-phase08-audit.mjs` | `4/4 PASS` | `0` |
| `scripts/e2e-phase10-visual-edit.mjs` | `9/9 PASS` | `0` |
| `scripts/e2e-phase07-multi-project.mjs` | `PASS` (`0` pageerrors) | `0` |
| `scripts/e2e-phase11b-guest-session.mjs` | `17/17 PASS` | `0` |
| `scripts/e2e-phase11b-actual-storage.mjs` | `30/30 PASS` | `0` |
| `scripts/qa-fix-05-verify.mjs` (3 consecutive runs) | `3/3 PASS` (`36` matrix rows, `0` pageerrors each) | `0` |

Note: Historical PNGs rewritten by regression scripts (`docs/qa/evidence/phase11b-followup`, `phase11b`, `phase12`, `qa-fix-05-after-*.png`) were restored via `git checkout --`.

---

## 13. Build and Security Gates

- `npm run typecheck`: `EXIT=0` (`0` errors)
- `npx tsc --noEmit -p tsconfig.node.json`: `EXIT=0` (`0` errors)
- `npm run lint`: `EXIT=0` (`0` errors, `0` warnings)
- `npm run verify:deploy`: `EXIT=0` (`7/12` functions, `11` rewrites, `7` COOP/COEP rules)
- `npm run build`: `EXIT=0` (`106,864 ms`, `dist/` `68,973,945` B, SW precache `16 entries` / `811.19 KiB`)
- `npm run verify:bundle`: `EXIT=0` (Initial JS `602.9 kB` / `181.4 kB` gzip; Initial CSS `186.7 kB` / `35.9 kB` gzip)
- `npm run audit:build-output`: `15/15 PASS` (`EXIT=0`)
- `VR_IN_INDEX`: `False`; `MONACO_IN_SW`: `False`
- `npm audit --omit=dev --json`: `0` critical, `1` high, `1` moderate (`2` total — unchanged existing `GB-QA-015`)
- `git diff --check`: `EXIT=0`

---

## 14. Updated Feature Verification Status

- **Original 48-feature inventory:** Unchanged at `44/48 = 91.7%` verified, `1` partial (`F-CORE-04`), `3` blocked, `0` broken.
- **Expanded 50-feature inventory:** Unchanged at `45/50 = 90.0%` verified, `2` partial (`F-CORE-04`, `F-P12-01`), `3` blocked, `0` broken.
  - **`F-P12-01` (Automated Visual Regression, `#163`):** Retained **`PARTIALLY WORKING`** (hardened and verified in automated/contract/E2E suites; `VR-03` and `VR-18` still require owner interactive `getDisplayMedia` acceptance).
  - **`F-P12-02` (Visual Regression Board, `#71`):** Remains **`VERIFIED WORKING`**.

---

## 15. Remaining Limitations

- `VR-03` (actual interactive live capture) and `VR-18` (live continuous stream auto-compare) remain **`BLOCKED`** pending manual owner approval in Chrome's `getDisplayMedia` picker dialog (`node scripts/manual-live-capture-qa.mjs`).
- Live Chromium-only Element Capture (`132+`), Region Capture (`104+`), and Capture Handle (`102+`) are unavailable on Firefox and Safari; those browsers safely fall back to `IMPORT ONLY`.
- Prior upstream/environment blockers remain unchanged (`GB-QA-015`, `GB-QA-016`, live external services, full GitHub issue bodies for `#163`/`#71`).
- Note: one earlier same-tick probe run (before logging `beforeActive`) printed `CSS` instead of `HTML`, likely due to hover timing; follow-up probe with `beforeActive` logged `opt-0` -> `HTML` cleanly and `qa-fix-05-verify.mjs` passed `3/3`.

---

## 16. Recommended Next Action

**B. PHASE 12 IMPLEMENTATION VERIFIED WHERE POSSIBLE — MANUAL BROWSER ACCEPTANCE STILL REQUIRED**
