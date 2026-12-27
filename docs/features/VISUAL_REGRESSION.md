# Visual Regression & Visual Regression Board (Issues #163 & #71)

GB Coder provides a local-first **Visual Regression Board** to capture or import real screenshots, compare pixels deterministically off the main thread, inspect visual differences, filter by viewport, and explicitly approve individual baseline updates without affecting other baselines or modifying source files.

Original handoff scope (`GB-Coder-Agent-Handoff.pdf`, page 5):
- **Issue #163 (Automated Visual Regression):** "Compare actual preview captures manually or after opted-in updates. Set viewport and tolerance. Detect a real style change without replacing the approved baseline."
- **Issue #71 (Visual Regression Board):** "Review baseline, current image and difference using #163. Filter by viewport. Approving one result must leave the other baselines untouched."

Note: Full GitHub issue body text for `#163` and `#71` was not independently available during local verification.

## How to Open

- **Preview Toolbar:** Click **Visual** next to **Audit** in the Live Preview toolbar.
- **Command Palette:** Press `Ctrl+Shift+P` (`Cmd+Shift+P`) and run **Visual Regression: Open Visual Regression Board**.

## Browser Capture Capabilities & Privacy Boundary

GB Coder keeps static previews inside an opaque sandbox (`sandbox="allow-scripts"` without `allow-same-origin`). Direct DOM screenshot cloning (`html-to-image`) cannot read pixels from opaque or cross-origin preview frames, and GB Coder never weakens sandboxing to bypass this boundary.

| Capture Path | Availability | Permission Required | Honest Label |
| --- | --- | --- | --- |
| Live Element Capture (`getDisplayMedia` + `RestrictionTarget.fromElement` + Capture Handle) | Chromium desktop 132+ in secure context | Yes (explicit user gesture; excludes overlays & unrelated tabs) | `Live Element Capture` |
| Live Region Capture (`getDisplayMedia` + `CropTarget.fromElement` + Capture Handle) | Chromium desktop 104+ in secure context | Yes (explicit user gesture; same-tab identity enforced; briefly hides modal chrome) | `Live Region Capture` |
| Imported Real Screenshot (PNG, JPEG, WebP) | All browsers (incl. offline) | Local file picker | `Imported Image` |
| Unverified Tab-Crop fallback | **Disabled (fail-closed)** | N/A | Unavailable (cannot prove current-tab identity) |
| Direct iframe DOM read | Disabled by design | N/A | Unavailable (`sandbox="allow-scripts"`) |

Privacy & cleanup guarantees:
- Unverified tab-crop fallbacks are disabled; if Element Capture and Region Capture cannot both prove preview-only ownership of this exact tab, capture is rejected and all tracks stop immediately.
- Per-document Capture Handle (`setCaptureHandleConfig` / `getCaptureHandle` / `capturehandlechange`) rejects foreign GB Coder tabs and stops active sessions on surface switch.
- Uncropped full-screen frames are never saved.
- All capture tracks stop immediately on cancel, error, modal close, project switch, or guest session exit.
- SVG and HTML files are blocked from screenshot import to prevent script execution.
- No screenshots are ever uploaded remotely.

## Workflow: Creating Baselines & Comparing Changes

1. Click **New Scenario**, enter a name, select a Phase 05 responsive viewport preset (`Desktop`, `Laptop`, `Tablet`, `Mobile`, `Small Mobile`, or `Custom`) and orientation.
2. Click **Capture Baseline** (live authorized capture) or **Import Baseline** (real PNG/JPEG/WebP file).
3. Make a CSS/HTML change to your project.
4. Click **Capture Current** or **Import Current**.
5. Click **Compare**. The dedicated Web Worker (`visualRegressionWorker.ts`) compares RGBA pixels using `premultiplied-rgba-chebyshev-v1` without modifying the approved baseline.
6. Switch between **Side-by-Side**, **Baseline**, **Current**, **Difference**, and **Overlay** views.
7. Optionally adjust tolerance thresholds:
   - **Pixel tol (%):** How different two pixel colors must be before counting the pixel as changed (alpha-premultiplied normalized max-channel delta).
   - **Allowed diff (%):** What percentage of differing pixels may be accepted (`difference-detected`) before reporting `exceeds-tolerance`.
8. Click **Approve Baseline** (and confirm) only when you intentionally want to replace that specific scenario baseline. Click **Keep Baseline** to reject. Approving one result leaves all other viewports, scenarios, projects, and source files untouched.

## Opt-In Automatic Comparison

- **Default:** `OFF`.
- Requires explicit user authorization of a live browser-tab capture session.
- Never triggers repeated permission prompts and never automatically approves a new baseline.
- Stops immediately if you click "Stop sharing" in the browser, close the modal, switch projects, or end a guest session.

## Dimension Mismatches

Screenshots are never silently rescaled before comparison. If baseline and current pixel dimensions differ, the result is reported as **Incompatible Size** with exact pixel counts so you can recapture at matching dimensions.

## Disposable Guest Session & Offline Behavior

- **Guest Sessions:** Scenarios, baselines, and diffs stay strictly in volatile tab memory (`GUEST MEMORY ONLY`). Ending the guest session wipes all guest visual data, stops capture tracks, and terminates comparison workers.
- **Offline:** Stored baselines, local comparisons (worker + fallback), diff reviews, and individual approvals work completely offline with zero network calls.
