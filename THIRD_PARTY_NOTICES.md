# Third-Party Notices and Licensing Attribution

GB Coder is licensed under the MIT License (`LICENSE`). It bundles or integrates the following third-party open-source packages, hosted runtimes, and starter ecosystems. All required copyright, permission, and license notices are preserved below for distributed builds.

## 1. Core Application Dependencies

| Package | Version | License | Notes / Attribution |
|---|---|---|---|
| `react`, `react-dom` | 18.3.1 | MIT | Meta Platforms, Inc. and affiliates |
| `monaco-editor`, `@monaco-editor/react` | 0.52.2 / 4.7.0 | MIT | Microsoft Corporation |
| `xterm`, `xterm-addon-fit` | 5.3.0 / 0.8.0 | MIT | Xterm.js authors |
| `esbuild-wasm` | 0.25.10 | MIT | Evan Wallace |
| `typescript`, `@typescript/ata` | 5.6.3 / 0.9.8 | Apache-2.0 / MIT | Microsoft Corporation |
| `@vue/compiler-sfc` | 3.5.40 | MIT | Evan You / Vue contributors |
| `isomorphic-git`, `@isomorphic-git/lightning-fs` | 1.44.12 / 4.10.5 | MIT | Isomorphic-Git contributors |
| `jszip` | 3.10.1 | MIT OR GPL-3.0-or-later | Stuart Knightley, David Duponchel, Franz Buchinger, António Afonso (distributed under MIT election) |
| `prettier` | 3.6.2 | MIT | James Long and contributors |
| `@supabase/supabase-js` | 2.118.0 | MIT | Supabase, Inc. |
| `@google/generative-ai` | 0.24.1 | Apache-2.0 | Google LLC |
| `@upstash/redis` | 1.38.0 | MIT | Upstash |
| `axios` | 1.22.0 | MIT | Matt Zabriskie |
| `e2b` | 2.68.0 | MIT | E2B (user BYOK API key required for cloud sandbox execution) |
| `@vscode/codicons` | 0.0.46-24 | CC-BY-4.0 | Microsoft Corporation (icon font & glyphs attributed per CC-BY-4.0) |
| `lucide-react` | 0.344.0 | ISC | Lucide Contributors / Cole Bemis (Feather) |
| `qrcode.react` | 4.2.0 | ISC | Paul O'Shannessy |
| `diff` | 5.2.2 | BSD-3-Clause | Kevin Decker |
| `react-diff-viewer-continued` | 3.4.0 | MIT | Contributors |
| `react-error-boundary` | 6.0.0 | MIT | Brian Vaughn |
| `react-hot-toast` | 2.6.0 | MIT | Timo Lins |
| `react-ga4` | 2.1.0 | MIT | Pricewaiter |
| `html-to-image` | 1.11.13 | MIT | bubkoo |
| `uuid` | 13.0.2 | MIT | Robert Kieffer and contributors |
| `buffer` | 6.0.3 | MIT | Feross Aboukhadijeh |
| `web-vitals` | 5.1.0 | Apache-2.0 | Google LLC |
| `@vercel/analytics` | 1.6.1 | MPL-2.0 | Vercel, Inc. |
| `vite-plugin-pwa` | 1.1.0 | MIT | Anthony Fu |
| `@fontsource-variable/manrope` | 5.3.0 | OFL-1.1 | Fontsource / Manrope authors |
| `react-aria-components` | 1.22.1 | Apache-2.0 | Adobe |

Additional marketing site attributions are documented in `apps/marketing/THIRD_PARTY.md`.

## 2. Hosted & On-Demand Browser Runtimes

1. **StackBlitz WebContainers (`@webcontainer/api` 1.6.4)**
   - The `@webcontainer/api` npm wrapper is MIT-licensed.
   - Executing Node.js workloads in browser WebContainers uses StackBlitz's hosted WebContainer runtime (`webcontainer.io` / `webcontainer-api.io`).
   - Free for open-source, educational, personal, and prototype projects; **commercial/for-profit production SaaS deployments require a commercial StackBlitz WebContainer API license and configured API key/client registration**.
2. **Pyodide (`pyodide` 0.27.4 via jsDelivr)**
   - Mozilla Public License 2.0 (MPL-2.0), loaded dynamically inside an isolated sandboxed Web Worker.
3. **PHP & WordPress Playground (`@php-wasm/universal`, `@php-wasm/web-8-3`, `@wp-playground/wordpress` 3.1.68)**
   - GPL-2.0-or-later / PHP License, loaded dynamically inside an isolated sandboxed Web Worker.
   - WordPress 6.7 core and `sqlite-database-integration` bundles are pinned to commit `5a816ff19c73305fcb917c56abdb7d048440a825` with SHA-256 verification.
4. **jq-web (`jq-web` 0.6.3)**
   - MIT License, loaded dynamically inside an isolated sandboxed Web Worker.

## 3. External Template Ecosystem Licenses

Template source files in `girishlade111/GB-CODER-TEMPLATES` include per-template `LICENSE` files. While starter scaffolding authored for GB Coder is MIT-licensed (except `wordpress-playground` under GPL-2.0-or-later), upstream packages installed by users inside their workspaces carry their own upstream licenses:
- **GSAP (`gsap-*` starters and optional CDN preset)**: GSAP Standard "No Charge" License (Webflow). Free for commercial websites and code-based developer IDEs; prohibited for building competing no-code visual animation builders.
- **Remotion (`remotion-react-ts` starter)**: Remotion License. Free for individuals and teams/companies with 3 or fewer members; teams of 4 or more require a paid Remotion Company License when using Remotion commercially.
- **Apache-2.0 / MIT starters (NativeScript, visionOS, Docusaurus, Astro, etc.)**: Governed by their respective upstream open-source licenses (`LICENSE` inside each template archive).

## 4. Required Copyright & License Texts

### Apache License 2.0 (Summary Reference)
Applies to `@google/generative-ai`, `@typescript/ata` components (`typescript`), `web-vitals`, `react-aria-components`.
Licensed under the Apache License, Version 2.0 (the "License"); you may not use these files except in compliance with the License. You may obtain a copy of the License at `https://www.apache.org/licenses/LICENSE-2.0`.

### Mozilla Public License 2.0 (Summary Reference)
Applies to `@vercel/analytics` and `pyodide`. Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0 (`https://mozilla.org/MPL/2.0/`).

### Creative Commons Attribution 4.0 International (CC-BY-4.0)
Applies to `@vscode/codicons` (Copyright (c) Microsoft Corporation). Attribution preserved per `https://creativecommons.org/licenses/by/4.0/`.

### BSD 3-Clause License (`diff`)
Copyright (c) 2009-2015, Kevin Decker (`kpdecker@gmail.com`). Redistribution and use in source and binary forms, with or without modification, are permitted provided that the above copyright notice, this list of conditions, and the following disclaimer are retained.

### ISC License (`lucide-react`, `qrcode.react`)
Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.
