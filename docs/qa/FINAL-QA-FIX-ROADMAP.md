# GB Coder — Final QA Fix Roadmap

Prioritized remediation roadmap for findings remaining after the Final Comprehensive QA Audit (do not begin automatically without owner authorization).

## Priority 1 — Owner Review / Upstream Security
1. **`GB-QA-015` (P1, Upstream Blocked):** Track next stable `monaco-editor` release vendoring `dompurify >= 3.5.0` (`GHSA-qm7q-q8h9-jg8q`, `GHSA-hrxw-jjj6-2g2j`). Re-verify `npm audit --omit=dev`, `qa-followup-04` (`5/5`), `qa-followup-04b`, and `monaco-worker-tests` upon upgrade.

## Priority 2 — Quick Application & Test Fixes (Pre-Release Polish)
2. **`GB-QA-020` (P2, App UX):** Raise dashboard project-card kebab menu portal/container above `workspace-restore-prompt` (`z-[9000]`) or auto-dismiss prompt when a card menu opens. Re-verify `scripts/e2e-phase06-dashboard.mjs`.
3. **`GB-QA-019` (P3, Test Script):** Move `localStorage.setItem('gb-coder-autosave-enabled', 'false')` in `scripts/e2e-phase04-timeline.mjs` above `await page.reload()` (lines `221-223`) so Scenario A deterministically disables autosave before React mounts.
4. **Update/retire `scripts/e2e-project-flow.mjs`:** Replace obsolete `new-project-style-plain`/`new-project-style-vscode` selectors and separate WebContainer live smoke check from static project CRUD.

## Priority 3 — Environment & Cross-Browser Verification
5. Run Firefox & WebKit smoke tests in an environment without proxy blocking on loopback ports.
6. Run interactive desktop `Ctrl+Plus` 200% zoom layout reflow verification.
7. Run live external integration acceptance in a staging environment with authorized test credentials (BYOK, Supabase, Redis, GitHub remote, WebContainer, native WASM, live deployment headers).
8. Check `320x568` `App shell cached for offline use.` toast placement so it does not temporarily overlap the bottom activity bar.

## Priority 4 — Planned Future Enhancements (Not QA Defects)
9. Revisit `GB-QA-016` HTML `autoSurround: 'never'` once upstream Monaco resolves the `LineTokens` mismatch.
10. Issue `#63` engine-level read-only SQL enforcement.
11. Optional authorized retirement of unmounted legacy `SessionManager.tsx` / `sessionDataService.ts`.
12. Phase 11B (`#91` Disposable Guest Session, `#69` Browser Storage State Lab) once owner clears security review.
