# Phase 12-FOLLOWUP Evidence Directory

Contents currently stored here:

- `capability-probe.json`: Live Chromium `151.0.7922.34` Web API capability probe output (`isSecureContext`, `crossOriginIsolated`, `getDisplayMedia`, `CropTarget`, `RestrictionTarget`, `BrowserCaptureMediaStreamTrack.prototype.cropTo` / `restrictTo`, Capture Handle) plus installed desktop Google Chrome version (`159.0.8154.113`).
- `vr-board-1366x768-dark.png` and `vr-board-390x844-dark.png`: Board UI screenshots captured after Phase 12-FOLLOWUP fixes (`ELEMENT CAPTURE` capability badge, fail-closed auto-compare gating, active capture indicator wiring).
- `evidence-baseline.png`, `evidence-current-changed.png`, `evidence-diff.png`: Reference real rendered `preview-iframe` PNGs (`340x220`, `8,922 px` / `11.9278%`) processed through the real file-import pipeline (`Imported Image`).

Not yet stored here (pending owner manual browser interaction):

- Live `getDisplayMedia` + Element/Region Capture baseline, unchanged current, changed current, and diff PNGs from `VISUAL-LIVE-QA` (`VR-03`).
- Live continuous auto-compare screenshots and stop-sharing confirmation (`VR-18`).

Run `node scripts/manual-live-capture-qa.mjs` in an interactive desktop session to launch headed Google Chrome `159` with only the harmless `VISUAL-LIVE-QA` fixture and complete `VR-03` / `VR-18`.
