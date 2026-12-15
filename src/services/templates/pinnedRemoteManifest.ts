import type { UnifiedTemplateDescriptor } from './templateTypes';

/**
 * App-Controlled Pinned Official Remote Template Manifest (Phase 13)
 *
 * Security boundary:
 * - Stores ONLY lightweight metadata, version, commit SHA, SHA-256 digest, and byte sizes.
 * - Zero template source payloads are bundled in GB Coder.
 * - Only remote artifacts whose (id, version, sha256, archiveSize) match an entry here
 *   are authenticated for automatic execution without an untrusted execution prompt.
 * - Remote catalog self-declarations cannot elevate trust without matching this manifest.
 */

export const PINNED_TEMPLATE_REPO = 'girishlade111/GB-CODER-TEMPLATES';
export const PINNED_TEMPLATE_COMMIT_SHA = '7fece3857adc1df1b496eb01bab22451e83217c4';

let runtimeCdnBaseUrlOverride: string | null = null;

export function setTemplateCdnBaseUrlOverride(url: string | null): void {
  runtimeCdnBaseUrlOverride = url ? url.replace(/\/+$/, '') : null;
}

export function getConfiguredTemplateCdnBaseUrl(): string | null {
  if (runtimeCdnBaseUrlOverride) return runtimeCdnBaseUrlOverride;
  try {
    const envUrl = (import.meta as unknown as { env?: Record<string, string | undefined> })?.env
      ?.VITE_TEMPLATE_CDN_BASE_URL;
    if (typeof envUrl === 'string' && envUrl.trim()) {
      return envUrl.trim().replace(/\/+$/, '');
    }
  } catch {
    // Ignore outside Vite runtime
  }
  return null;
}

/**
 * CORS/CORP-compatible static artifact delivery endpoints verified against COEP: require-corp.
 * Avoids GitHub REST API rate limits and redirects from github.com/releases/download.
 */
export function getRemoteTemplateBaseUrls(): string[] {
  const configured = getConfiguredTemplateCdnBaseUrl();
  const commit = PINNED_TEMPLATE_COMMIT_SHA;
  const defaults = [
    `https://raw.githubusercontent.com/${PINNED_TEMPLATE_REPO}/${commit}/dist`,
    `https://cdn.jsdelivr.net/gh/${PINNED_TEMPLATE_REPO}@${commit}/dist`,
    'https://girishlade111.github.io/GB-CODER-TEMPLATES',
  ];
  return configured ? [configured, ...defaults.filter((u) => u !== configured)] : defaults;
}

export const PINNED_REMOTE_TEMPLATES: readonly UnifiedTemplateDescriptor[] = [
  {
    "id": "bootstrap5-js",
    "aliases": [
      "bootstrap5",
      "bootstrap"
    ],
    "name": "Bootstrap 5 (JavaScript)",
    "title": "Bootstrap 5 + Vite + JavaScript",
    "description": "Responsive Bootstrap 5.3 UI starter bundled cleanly with Vite and Popper.",
    "kind": "starter",
    "framework": "bootstrap",
    "language": "JavaScript",
    "languageVariant": "JavaScript + CSS",
    "variants": [
      "JavaScript"
    ],
    "variantGroup": "bootstrap",
    "category": "plain",
    "categories": [
      "Frontend",
      "Vanilla"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/main.js",
    "dependencies": {
      "@popperjs/core": "^2.11.8",
      "bootstrap": "^5.3.3"
    },
    "devDependencies": {
      "vite": "^5.4.14"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 5173,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "bootstrap",
    "iconKey": "layout",
    "badge": "Experimental",
    "tags": [
      "bootstrap",
      "bootstrap5",
      "css",
      "vite",
      "javascript",
      "frontend"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: configured for Vite/WebContainer execution; individual browser runtime verification pending.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/bootstrap5-js/1.0.0/bootstrap5-js.zip",
      "manifestPath": "templates/bootstrap5-js/1.0.0/manifest.json",
      "sha256": "40f46ca37ce200808a5e5380059e3f03842029d8d5d4c56823511fc306f391f9",
      "archiveSize": 2269,
      "uncompressedSize": 3228,
      "fileCount": 5,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "effector-ts",
    "aliases": [
      "effector"
    ],
    "name": "Effector (TypeScript)",
    "title": "Effector + React + TypeScript",
    "description": "Predictable Effector reactive state manager with React bindings and TypeScript.",
    "kind": "starter",
    "framework": "effector",
    "language": "TypeScript",
    "languageVariant": "TypeScript + TSX",
    "variants": [
      "TypeScript"
    ],
    "variantGroup": "effector",
    "category": "react",
    "categories": [
      "Frontend"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/main.tsx",
    "dependencies": {
      "effector": "^23.3.0",
      "effector-react": "^23.2.0",
      "react": "^18.3.1",
      "react-dom": "^18.3.1"
    },
    "devDependencies": {
      "@types/react": "^18.3.12",
      "@types/react-dom": "^18.3.1",
      "@vitejs/plugin-react": "^4.3.4",
      "typescript": "^5.7.2",
      "vite": "^5.4.14"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 5173,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "effector",
    "iconKey": "blocks",
    "badge": "Experimental",
    "tags": [
      "effector",
      "state-management",
      "react",
      "typescript",
      "vite",
      "frontend"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: configured for Vite/WebContainer execution; individual browser runtime verification pending.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/effector-ts/1.0.0/effector-ts.zip",
      "manifestPath": "templates/effector-ts/1.0.0/manifest.json",
      "sha256": "1393cd3f7577ef51c514503005a04eb195097c0139cef709734057d04406f3e7",
      "archiveSize": 3277,
      "uncompressedSize": 4292,
      "fileCount": 9,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "ember-js",
    "aliases": [
      "ember"
    ],
    "name": "Ember.js (JavaScript)",
    "title": "Ember.js 5 (JavaScript)",
    "description": "Official Ember 5 CLI starter structure with Glimmer components and routes.",
    "kind": "starter",
    "framework": "ember",
    "language": "JavaScript",
    "languageVariant": "JavaScript + Handlebars",
    "variants": [
      "JavaScript",
      "TypeScript"
    ],
    "variantGroup": "ember",
    "category": "plain",
    "categories": [
      "Frontend"
    ],
    "difficulty": "advanced",
    "author": "GB Coder",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "app/app.js",
    "dependencies": {},
    "devDependencies": {
      "ember-cli": "^5.12.0",
      "ember-source": "^5.12.0",
      "loader.js": "^4.7.0"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm start",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 4200,
      "executionKind": "dev-server",
      "autoInstall": false,
      "autoStart": false
    },
    "icon": "ember",
    "iconKey": "layers",
    "badge": "Experimental",
    "tags": [
      "ember",
      "emberjs",
      "glimmer",
      "javascript",
      "frontend"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: Ember CLI Broccoli builds can be heavy inside WebContainer.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/ember-js/1.0.0/ember-js.zip",
      "manifestPath": "templates/ember-js/1.0.0/manifest.json",
      "sha256": "669f4133f2390d755f2e554a95c2ede05896dbfabbf33cc4ba6aac1b131af563",
      "archiveSize": 2512,
      "uncompressedSize": 2524,
      "fileCount": 8,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "ember-ts",
    "aliases": [
      "ember-typescript"
    ],
    "name": "Ember.js (TypeScript)",
    "title": "Ember.js 5 (TypeScript)",
    "description": "Official Ember 5 TypeScript application configuration with Ember CLI.",
    "kind": "starter",
    "framework": "ember",
    "language": "TypeScript",
    "languageVariant": "TypeScript + Handlebars",
    "variants": [
      "JavaScript",
      "TypeScript"
    ],
    "variantGroup": "ember",
    "category": "plain",
    "categories": [
      "Frontend"
    ],
    "difficulty": "advanced",
    "author": "GB Coder",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "app/app.ts",
    "dependencies": {},
    "devDependencies": {
      "@types/rsvp": "^4.0.9",
      "ember-cli": "^5.12.0",
      "ember-cli-typescript": "^5.3.0",
      "ember-source": "^5.12.0",
      "loader.js": "^4.7.0",
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm start",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 4200,
      "executionKind": "dev-server",
      "autoInstall": false,
      "autoStart": false
    },
    "icon": "ember",
    "iconKey": "layers",
    "badge": "Experimental",
    "tags": [
      "ember",
      "emberjs",
      "typescript",
      "frontend"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: Ember CLI with ember-cli-babel TypeScript pipeline.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/ember-ts/1.0.0/ember-ts.zip",
      "manifestPath": "templates/ember-ts/1.0.0/manifest.json",
      "sha256": "35d5e972a9badc5e65aba44402e6cde9c25d475fc22e12101de4be820956a354",
      "archiveSize": 2786,
      "uncompressedSize": 2831,
      "fileCount": 9,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "lit-js",
    "aliases": [
      "lit"
    ],
    "name": "Lit (JavaScript)",
    "title": "Lit 3 Web Components (JavaScript)",
    "description": "Standards-based Web Components built with Lit 3 and Vite.",
    "kind": "starter",
    "framework": "lit",
    "language": "JavaScript",
    "languageVariant": "JavaScript ES Modules",
    "variants": [
      "JavaScript",
      "TypeScript"
    ],
    "variantGroup": "lit",
    "category": "plain",
    "categories": [
      "Frontend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/my-element.js",
    "dependencies": {
      "lit": "^3.2.1"
    },
    "devDependencies": {
      "vite": "^5.4.14"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 5173,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "lit",
    "iconKey": "blocks",
    "badge": "Experimental",
    "tags": [
      "lit",
      "web-components",
      "vite",
      "javascript",
      "frontend"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: configured for Vite/WebContainer execution; individual browser runtime verification pending.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/lit-js/1.0.0/lit-js.zip",
      "manifestPath": "templates/lit-js/1.0.0/manifest.json",
      "sha256": "0d3d19df69f4c169a01e848acc368b0b3c91bdff6aab0f270bcd61e43c354d2b",
      "archiveSize": 2339,
      "uncompressedSize": 3281,
      "fileCount": 5,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "lit-ts",
    "aliases": [
      "lit-typescript"
    ],
    "name": "Lit (TypeScript)",
    "title": "Lit 3 Web Components (TypeScript)",
    "description": "Type-safe Lit 3 custom elements with reactive properties and Vite.",
    "kind": "starter",
    "framework": "lit",
    "language": "TypeScript",
    "languageVariant": "TypeScript + Decorators",
    "variants": [
      "JavaScript",
      "TypeScript"
    ],
    "variantGroup": "lit",
    "category": "plain",
    "categories": [
      "Frontend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/my-element.ts",
    "dependencies": {
      "lit": "^3.2.1"
    },
    "devDependencies": {
      "typescript": "^5.7.2",
      "vite": "^5.4.14"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 5173,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "lit",
    "iconKey": "blocks",
    "badge": "Experimental",
    "tags": [
      "lit",
      "web-components",
      "vite",
      "typescript",
      "frontend"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: configured for Vite/WebContainer execution; individual browser runtime verification pending.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/lit-ts/1.0.0/lit-ts.zip",
      "manifestPath": "templates/lit-ts/1.0.0/manifest.json",
      "sha256": "cba117aaee0f090c7acad5b85769bb392ce8e3784617a9f718b637debdefe387",
      "archiveSize": 2624,
      "uncompressedSize": 3575,
      "fileCount": 6,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "preact-js",
    "aliases": [
      "preact"
    ],
    "name": "Preact (JavaScript)",
    "title": "Preact + Vite + JavaScript",
    "description": "Lightweight 3 kB React-compatible Preact workspace powered by Vite.",
    "kind": "starter",
    "framework": "preact",
    "language": "JavaScript",
    "languageVariant": "JavaScript + JSX",
    "variants": [
      "JavaScript",
      "TypeScript"
    ],
    "variantGroup": "preact",
    "category": "react",
    "categories": [
      "Frontend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/main.jsx",
    "dependencies": {
      "preact": "^10.25.4"
    },
    "devDependencies": {
      "@preact/preset-vite": "^2.9.0",
      "vite": "^5.4.14"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 5173,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "preact",
    "iconKey": "atom",
    "badge": "Experimental",
    "tags": [
      "preact",
      "vite",
      "javascript",
      "jsx",
      "frontend"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: configured for Vite/WebContainer execution; individual browser runtime verification pending.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/preact-js/1.0.0/preact-js.zip",
      "manifestPath": "templates/preact-js/1.0.0/manifest.json",
      "sha256": "72f857b3334259b9a6ebb9eae18bee723a7190f492a97a37f073d6c5e9ef23d6",
      "archiveSize": 2732,
      "uncompressedSize": 3201,
      "fileCount": 8,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "preact-ts",
    "aliases": [
      "preact-typescript"
    ],
    "name": "Preact (TypeScript)",
    "title": "Preact + Vite + TypeScript",
    "description": "Type-safe Preact starter using @preact/preset-vite and TypeScript.",
    "kind": "starter",
    "framework": "preact",
    "language": "TypeScript",
    "languageVariant": "TypeScript + TSX",
    "variants": [
      "JavaScript",
      "TypeScript"
    ],
    "variantGroup": "preact",
    "category": "react",
    "categories": [
      "Frontend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "supportStatus": "ready",
    "verificationStatus": "verified",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/main.tsx",
    "dependencies": {
      "preact": "^10.25.4"
    },
    "devDependencies": {
      "@preact/preset-vite": "^2.9.0",
      "typescript": "^5.7.2",
      "vite": "^5.4.14"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 5173,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "preact",
    "iconKey": "atom",
    "badge": "Verified",
    "tags": [
      "preact",
      "vite",
      "typescript",
      "tsx",
      "frontend"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Runs natively in WebContainer using @preact/preset-vite.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/preact-ts/1.0.0/preact-ts.zip",
      "manifestPath": "templates/preact-ts/1.0.0/manifest.json",
      "sha256": "56a6c44154f6afe1b38a935db0ba51ffc58afaa2a207adfc8a27d185d006063d",
      "archiveSize": 3027,
      "uncompressedSize": 3533,
      "fileCount": 9,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "qwik-js",
    "aliases": [
      "qwik"
    ],
    "name": "Qwik (JavaScript)",
    "title": "Qwik + Vite + JavaScript",
    "description": "Resumable Qwik SPA starter configured for browser WebContainer execution.",
    "kind": "starter",
    "framework": "qwik",
    "language": "JavaScript",
    "languageVariant": "JavaScript + JSX",
    "variants": [
      "JavaScript",
      "TypeScript"
    ],
    "variantGroup": "qwik",
    "category": "react",
    "categories": [
      "Frontend"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/main.jsx",
    "dependencies": {},
    "devDependencies": {
      "@builder.io/qwik": "^1.10.0",
      "vite": "^5.4.14"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 5173,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "qwik",
    "iconKey": "rocket",
    "badge": "Experimental",
    "tags": [
      "qwik",
      "vite",
      "javascript",
      "resumable",
      "frontend"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: uses @builder.io/qwik CSR mode with Vite in WebContainer.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/qwik-js/1.0.0/qwik-js.zip",
      "manifestPath": "templates/qwik-js/1.0.0/manifest.json",
      "sha256": "67707e7ecc89263499074e503d1f6ac05a8c4d3790266989be80faa0c174ebd1",
      "archiveSize": 2768,
      "uncompressedSize": 3266,
      "fileCount": 8,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "qwik-ts",
    "aliases": [
      "qwik-typescript"
    ],
    "name": "Qwik (TypeScript)",
    "title": "Qwik + Vite + TypeScript",
    "description": "Type-safe Qwik CSR starter using component$ and useSignal.",
    "kind": "starter",
    "framework": "qwik",
    "language": "TypeScript",
    "languageVariant": "TypeScript + TSX",
    "variants": [
      "JavaScript",
      "TypeScript"
    ],
    "variantGroup": "qwik",
    "category": "react",
    "categories": [
      "Frontend"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/main.tsx",
    "dependencies": {},
    "devDependencies": {
      "@builder.io/qwik": "^1.10.0",
      "typescript": "^5.7.2",
      "vite": "^5.4.14"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 5173,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "qwik",
    "iconKey": "rocket",
    "badge": "Experimental",
    "tags": [
      "qwik",
      "vite",
      "typescript",
      "tsx",
      "frontend"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: uses @builder.io/qwik CSR mode with Vite in WebContainer.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/qwik-ts/1.0.0/qwik-ts.zip",
      "manifestPath": "templates/qwik-ts/1.0.0/manifest.json",
      "sha256": "0927cb525e9902f9cc4f99f2dcf7734e6e4b540b38f2a2dd064fc3f07e3a9dff",
      "archiveSize": 3084,
      "uncompressedSize": 3624,
      "fileCount": 9,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "react-ts",
    "aliases": [
      "react-vite-ts",
      "react-typescript"
    ],
    "name": "React (TypeScript)",
    "title": "React + Vite + TypeScript",
    "description": "Type-safe React 18 workspace with Vite, TSX components, and HMR.",
    "kind": "starter",
    "framework": "react-vite",
    "language": "TypeScript",
    "languageVariant": "TypeScript + TSX",
    "variants": [
      "JavaScript",
      "TypeScript"
    ],
    "variantGroup": "react",
    "category": "react",
    "categories": [
      "Popular",
      "Frontend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "react",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/main.tsx",
    "dependencies": {
      "react": "^18.3.1",
      "react-dom": "^18.3.1"
    },
    "devDependencies": {
      "@types/react": "^18.3.12",
      "@types/react-dom": "^18.3.1",
      "@vitejs/plugin-react": "^4.3.4",
      "typescript": "^5.7.2",
      "vite": "^5.4.14"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 5173,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "react",
    "iconKey": "react",
    "badge": "Experimental · TypeScript",
    "tags": [
      "react",
      "vite",
      "typescript",
      "tsx",
      "frontend",
      "hmr"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: configured for Vite/WebContainer execution; individual browser runtime verification pending.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/react-ts/1.0.0/react-ts.zip",
      "manifestPath": "templates/react-ts/1.0.0/manifest.json",
      "sha256": "7da1f0d5da6a23d045237651c1a10224cb0fc8433e696a97bc14346b0d5639a0",
      "archiveSize": 16052,
      "uncompressedSize": 63249,
      "fileCount": 10,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "solid-js",
    "aliases": [
      "solid",
      "solidjs-js"
    ],
    "name": "SolidJS (JavaScript)",
    "title": "SolidJS + Vite + JavaScript",
    "description": "Fine-grained reactive SolidJS starter powered by Vite.",
    "kind": "starter",
    "framework": "solid",
    "language": "JavaScript",
    "languageVariant": "JavaScript + JSX",
    "variants": [
      "JavaScript",
      "TypeScript"
    ],
    "variantGroup": "solid",
    "category": "react",
    "categories": [
      "Frontend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/index.jsx",
    "dependencies": {
      "solid-js": "^1.9.4"
    },
    "devDependencies": {
      "vite": "^5.4.14",
      "vite-plugin-solid": "^2.11.0"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 5173,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "solid",
    "iconKey": "layers",
    "badge": "Experimental",
    "tags": [
      "solid",
      "solidjs",
      "vite",
      "javascript",
      "signals",
      "frontend"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: configured for Vite/WebContainer execution; individual browser runtime verification pending.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/solid-js/1.0.0/solid-js.zip",
      "manifestPath": "templates/solid-js/1.0.0/manifest.json",
      "sha256": "e06e214b6b8436c78617eef0ed25056020095e9149aa6e047028c23e2ffebd1c",
      "archiveSize": 2754,
      "uncompressedSize": 3242,
      "fileCount": 8,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "solid-ts",
    "aliases": [
      "solidjs-ts",
      "solid-typescript"
    ],
    "name": "SolidJS (TypeScript)",
    "title": "SolidJS + Vite + TypeScript",
    "description": "Type-safe SolidJS signal architecture with TSX and Vite.",
    "kind": "starter",
    "framework": "solid",
    "language": "TypeScript",
    "languageVariant": "TypeScript + TSX",
    "variants": [
      "JavaScript",
      "TypeScript"
    ],
    "variantGroup": "solid",
    "category": "react",
    "categories": [
      "Frontend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/index.tsx",
    "dependencies": {
      "solid-js": "^1.9.4"
    },
    "devDependencies": {
      "typescript": "^5.7.2",
      "vite": "^5.4.14",
      "vite-plugin-solid": "^2.11.0"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 5173,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "solid",
    "iconKey": "layers",
    "badge": "Experimental",
    "tags": [
      "solid",
      "solidjs",
      "vite",
      "typescript",
      "tsx",
      "frontend"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: configured for Vite/WebContainer execution; individual browser runtime verification pending.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/solid-ts/1.0.0/solid-ts.zip",
      "manifestPath": "templates/solid-ts/1.0.0/manifest.json",
      "sha256": "061e4ebaa27d6af6ef2862f0fdfde8a1b3932e8efacc16d0207c8d8f81bcdf5d",
      "archiveSize": 3067,
      "uncompressedSize": 3607,
      "fileCount": 9,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "svelte-js",
    "aliases": [
      "svelte",
      "svelte-starter"
    ],
    "name": "Svelte 5 (JavaScript)",
    "title": "Svelte 5 + Vite + JavaScript",
    "description": "Compiled Svelte 5 reactive UI starter using runes and Vite.",
    "kind": "starter",
    "framework": "svelte",
    "language": "JavaScript",
    "languageVariant": "JavaScript + Svelte",
    "variants": [
      "JavaScript",
      "TypeScript"
    ],
    "variantGroup": "svelte",
    "category": "plain",
    "categories": [
      "Popular",
      "Frontend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "supportStatus": "ready",
    "verificationStatus": "verified",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/main.js",
    "dependencies": {},
    "devDependencies": {
      "@sveltejs/vite-plugin-svelte": "^4.0.4",
      "svelte": "^5.19.0",
      "vite": "^5.4.14"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 5173,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "svelte",
    "iconKey": "rocket",
    "badge": "Verified",
    "tags": [
      "svelte",
      "svelte5",
      "vite",
      "javascript",
      "frontend"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Compiled in browser WebContainer with @sveltejs/vite-plugin-svelte.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/svelte-js/1.0.0/svelte-js.zip",
      "manifestPath": "templates/svelte-js/1.0.0/manifest.json",
      "sha256": "1f6df6b7c29586d4ce9e31714915bc7384df0f2b5f9d46d0ef832ca91e672d5d",
      "archiveSize": 2879,
      "uncompressedSize": 3214,
      "fileCount": 9,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "svelte-ts",
    "aliases": [
      "svelte-typescript"
    ],
    "name": "Svelte 5 (TypeScript)",
    "title": "Svelte 5 + Vite + TypeScript",
    "description": "Type-safe Svelte 5 starter with runes, lang=\"ts\" components, and Vite.",
    "kind": "starter",
    "framework": "svelte",
    "language": "TypeScript",
    "languageVariant": "TypeScript + Svelte",
    "variants": [
      "JavaScript",
      "TypeScript"
    ],
    "variantGroup": "svelte",
    "category": "plain",
    "categories": [
      "Frontend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/main.ts",
    "dependencies": {},
    "devDependencies": {
      "@sveltejs/vite-plugin-svelte": "^4.0.4",
      "svelte": "^5.19.0",
      "typescript": "^5.7.2",
      "vite": "^5.4.14"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 5173,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "svelte",
    "iconKey": "rocket",
    "badge": "Experimental",
    "tags": [
      "svelte",
      "svelte5",
      "vite",
      "typescript",
      "frontend"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: configured for Vite/WebContainer execution; individual browser runtime verification pending.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/svelte-ts/1.0.0/svelte-ts.zip",
      "manifestPath": "templates/svelte-ts/1.0.0/manifest.json",
      "sha256": "82aa9b7f529cb8ce0e4d505d857b4c7e040e853a2069d27b87c10b57bbb1f182",
      "archiveSize": 3159,
      "uncompressedSize": 3524,
      "fileCount": 10,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "vue-ts",
    "aliases": [
      "vue-vite-ts",
      "vue-typescript"
    ],
    "name": "Vue 3 (TypeScript)",
    "title": "Vue 3 + Vite + TypeScript",
    "description": "Vue 3 Composition API starter with TypeScript SFC support and Vite.",
    "kind": "starter",
    "framework": "vue-vite",
    "language": "TypeScript",
    "languageVariant": "TypeScript + SFC",
    "variants": [
      "JavaScript",
      "TypeScript"
    ],
    "variantGroup": "vue",
    "category": "vue",
    "categories": [
      "Popular",
      "Frontend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "vue",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/main.ts",
    "dependencies": {
      "vue": "^3.5.13"
    },
    "devDependencies": {
      "@vitejs/plugin-vue": "^5.2.1",
      "typescript": "^5.7.2",
      "vite": "^5.4.14"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 5173,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "vue",
    "iconKey": "vue",
    "badge": "Experimental · TypeScript",
    "tags": [
      "vue",
      "vue3",
      "vite",
      "typescript",
      "sfc",
      "frontend"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: configured for Vite/WebContainer execution; individual browser runtime verification pending.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/vue-ts/1.0.0/vue-ts.zip",
      "manifestPath": "templates/vue-ts/1.0.0/manifest.json",
      "sha256": "1cfa5fb27e324fa2fb7c5ee6a421ffa72e26aab9c6a68be69e3000f5936493c9",
      "archiveSize": 3019,
      "uncompressedSize": 3561,
      "fileCount": 9,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "node-blank",
    "aliases": [
      "nodejs-blank",
      "node-starter"
    ],
    "name": "Node.js Blank",
    "title": "Node.js Blank CLI",
    "description": "Clean Node.js ES module entrypoint for scripts and CLI utilities.",
    "kind": "starter",
    "framework": "node-cli",
    "language": "JavaScript",
    "languageVariant": "Node.js ESM",
    "variants": [
      "JavaScript"
    ],
    "category": "plain",
    "categories": [
      "Vanilla",
      "Backend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "supportStatus": "ready",
    "verificationStatus": "cli-only",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "index.js",
    "dependencies": {},
    "devDependencies": {},
    "startupConfig": {
      "requiresInstall": false,
      "requiresBuildStep": false,
      "devCommand": null,
      "buildCommand": null,
      "testCommand": "node index.js",
      "defaultPort": null,
      "executionKind": "cli-only",
      "autoInstall": false,
      "autoStart": false
    },
    "icon": "node",
    "iconKey": "terminal",
    "badge": "CLI Only",
    "tags": [
      "node",
      "nodejs",
      "cli",
      "esm",
      "vanilla"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "CLI-only starter without HTTP port. Run node index.js in WebContainer Terminal.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/node-blank/1.0.0/node-blank.zip",
      "manifestPath": "templates/node-blank/1.0.0/manifest.json",
      "sha256": "bd10e226a4135f53022cecf8de531183878aaa44f6ab686ab59ac2ed13e76f24",
      "archiveSize": 1312,
      "uncompressedSize": 1434,
      "fileCount": 4,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "node-nodemon",
    "aliases": [
      "nodemon",
      "nodejs-nodemon"
    ],
    "name": "Node.js + Nodemon",
    "title": "Node.js HTTP Server + Nodemon",
    "description": "Auto-reloading Node.js HTTP web server powered by nodemon.",
    "kind": "starter",
    "framework": "node-server",
    "language": "JavaScript",
    "languageVariant": "Node.js ESM",
    "variants": [
      "JavaScript"
    ],
    "category": "plain",
    "categories": [
      "Vanilla",
      "Backend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "server.js",
    "dependencies": {},
    "devDependencies": {
      "nodemon": "^3.1.9"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": false,
      "devCommand": "npm run dev",
      "buildCommand": null,
      "testCommand": null,
      "defaultPort": 3000,
      "executionKind": "web-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "node",
    "iconKey": "terminal",
    "badge": "Experimental · Web Server",
    "tags": [
      "node",
      "nodemon",
      "http",
      "server",
      "vanilla"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Experimental: configured for nodemon HTTP web server in WebContainer; individual browser runtime verification pending.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/node-nodemon/1.0.0/node-nodemon.zip",
      "manifestPath": "templates/node-nodemon/1.0.0/manifest.json",
      "sha256": "c7af99f2877fb0370e676eb8f49ed1b9000b22eda1ea14aa97c145f6ee4680c5",
      "archiveSize": 1810,
      "uncompressedSize": 2334,
      "fileCount": 4,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "rxjs-starter",
    "aliases": [
      "rxjs",
      "rxjs-ts"
    ],
    "name": "RxJS (TypeScript)",
    "title": "RxJS 7 Observables + Vite",
    "description": "Reactive programming workspace using RxJS 7 streams, operators, and Vite.",
    "kind": "starter",
    "framework": "rxjs",
    "language": "TypeScript",
    "languageVariant": "TypeScript + RxJS",
    "variants": [
      "TypeScript"
    ],
    "category": "plain",
    "categories": [
      "Vanilla"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/main.ts",
    "dependencies": {
      "rxjs": "^7.8.1"
    },
    "devDependencies": {
      "typescript": "^5.7.2",
      "vite": "^5.4.14"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 5173,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "rxjs",
    "iconKey": "rocket",
    "badge": "Experimental",
    "tags": [
      "rxjs",
      "reactive",
      "observables",
      "typescript",
      "vite",
      "vanilla"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: configured for Vite/WebContainer execution; individual browser runtime verification pending.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/rxjs-starter/1.0.0/rxjs-starter.zip",
      "manifestPath": "templates/rxjs-starter/1.0.0/manifest.json",
      "sha256": "9db5ef6df7766a75f8724f9c38d85e72388619ecf069a4085430cccb915efb79",
      "archiveSize": 2704,
      "uncompressedSize": 3537,
      "fileCount": 7,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "vanilla-js",
    "aliases": [
      "vite-vanilla",
      "vanilla-javascript"
    ],
    "name": "Vanilla JavaScript",
    "title": "Vanilla JS + Vite",
    "description": "Modern ES module JavaScript workspace bundled with Vite HMR.",
    "kind": "starter",
    "framework": "vanilla",
    "language": "JavaScript",
    "languageVariant": "JavaScript (ESM)",
    "variants": [
      "JavaScript",
      "TypeScript"
    ],
    "variantGroup": "vanilla",
    "category": "plain",
    "categories": [
      "Popular",
      "Vanilla"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/main.js",
    "dependencies": {},
    "devDependencies": {
      "vite": "^5.4.14"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 5173,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "javascript",
    "iconKey": "file-code",
    "badge": "Experimental",
    "tags": [
      "vanilla",
      "javascript",
      "vite",
      "esm"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: configured for Vite/WebContainer execution; individual browser runtime verification pending.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/vanilla-js/1.0.0/vanilla-js.zip",
      "manifestPath": "templates/vanilla-js/1.0.0/manifest.json",
      "sha256": "1c34a9b3af1201acab5923e069848b6463eb1ddfbf42d41c636eeffbe3f347fb",
      "archiveSize": 2334,
      "uncompressedSize": 2936,
      "fileCount": 6,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "vanilla-ts",
    "aliases": [
      "typescript",
      "vite-ts",
      "vanilla-typescript"
    ],
    "name": "Vanilla TypeScript",
    "title": "Vanilla TS + Vite",
    "description": "Zero-framework TypeScript starter with strict type-checking and Vite HMR.",
    "kind": "starter",
    "framework": "typescript",
    "language": "TypeScript",
    "languageVariant": "TypeScript (ESM)",
    "variants": [
      "JavaScript",
      "TypeScript"
    ],
    "variantGroup": "vanilla",
    "category": "plain",
    "categories": [
      "Popular",
      "Vanilla"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "supportStatus": "ready",
    "verificationStatus": "verified",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/main.ts",
    "dependencies": {},
    "devDependencies": {
      "typescript": "^5.7.2",
      "vite": "^5.4.14"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 5173,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "typescript",
    "iconKey": "file-code",
    "badge": "Verified",
    "tags": [
      "vanilla",
      "typescript",
      "vite",
      "strict"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Runs natively in WebContainer via Vite dev server.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/vanilla-ts/1.0.0/vanilla-ts.zip",
      "manifestPath": "templates/vanilla-ts/1.0.0/manifest.json",
      "sha256": "bb3239957de2db561cc02b05dd89f5653d3c738453c80deb825e47a8dd28129a",
      "archiveSize": 2683,
      "uncompressedSize": 3395,
      "fileCount": 7,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "vitest-starter",
    "aliases": [
      "vitest",
      "vitest-ts"
    ],
    "name": "Vitest",
    "title": "Vitest Unit Testing Starter",
    "description": "Fast unit testing workspace using Vitest with TypeScript math/logic examples.",
    "kind": "starter",
    "framework": "vitest",
    "language": "TypeScript",
    "languageVariant": "TypeScript + Vitest",
    "variants": [
      "TypeScript"
    ],
    "category": "plain",
    "categories": [
      "Vanilla"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "supportStatus": "ready",
    "verificationStatus": "cli-only",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/math.test.ts",
    "dependencies": {},
    "devDependencies": {
      "typescript": "^5.7.2",
      "vitest": "^2.1.8"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": false,
      "devCommand": null,
      "buildCommand": null,
      "testCommand": "npm test",
      "defaultPort": null,
      "executionKind": "test-runner",
      "autoInstall": true,
      "autoStart": false
    },
    "icon": "vitest",
    "iconKey": "wrench",
    "badge": "Test Runner",
    "tags": [
      "vitest",
      "testing",
      "unit-tests",
      "typescript",
      "vanilla"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Test-runner starter without HTTP dev server. Run npm test in Terminal.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/vitest-starter/1.0.0/vitest-starter.zip",
      "manifestPath": "templates/vitest-starter/1.0.0/manifest.json",
      "sha256": "a338a957aba6300409429bf9ee6e68be21807bccc9af371998a04f22760dbe70",
      "archiveSize": 1654,
      "uncompressedSize": 1898,
      "fileCount": 5,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "webpack-starter",
    "aliases": [
      "webpack",
      "webpack5"
    ],
    "name": "Webpack 5",
    "title": "Webpack 5 + Dev Server",
    "description": "Module bundler starter configured with Webpack 5, HtmlWebpackPlugin, and webpack-dev-server.",
    "kind": "starter",
    "framework": "webpack",
    "language": "JavaScript",
    "languageVariant": "JavaScript (CommonJS/ESM)",
    "variants": [
      "JavaScript"
    ],
    "category": "plain",
    "categories": [
      "Vanilla",
      "Frontend"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/index.js",
    "dependencies": {},
    "devDependencies": {
      "css-loader": "^7.1.2",
      "html-webpack-plugin": "^5.6.3",
      "style-loader": "^4.0.0",
      "webpack": "^5.97.1",
      "webpack-cli": "^5.1.4",
      "webpack-dev-server": "^5.2.0"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 8080,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "webpack",
    "iconKey": "blocks",
    "badge": "Experimental",
    "tags": [
      "webpack",
      "bundler",
      "dev-server",
      "javascript",
      "vanilla"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: configured for Vite/WebContainer execution; individual browser runtime verification pending.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "7fece3857adc1df1b496eb01bab22451e83217c4",
      "archivePath": "templates/webpack-starter/1.0.0/webpack-starter.zip",
      "manifestPath": "templates/webpack-starter/1.0.0/manifest.json",
      "sha256": "2f3fdf8d624549df20fc75796e8815c1a4542d767f43ed5f35205ec525521ad8",
      "archiveSize": 2651,
      "uncompressedSize": 3224,
      "fileCount": 7,
      "trustVerifiedByPinnedManifest": true
    }
  }
];

const PINNED_BY_ID = new Map<string, UnifiedTemplateDescriptor>(
  PINNED_REMOTE_TEMPLATES.map((item) => [item.id, item]),
);

export function getPinnedOfficialManifestEntry(id: string): UnifiedTemplateDescriptor | undefined {
  return PINNED_BY_ID.get(id);
}

/**
 * Strictly authenticates a remote artifact against the app-controlled pinned manifest.
 */
export function isPinnedOfficialArtifact(candidate: {
  id: string;
  version?: string;
  sha256?: string;
  archiveSize?: number;
}): boolean {
  const pinned = PINNED_BY_ID.get(candidate.id);
  if (!pinned?.remoteMetadata) return false;
  if (!candidate.version || !candidate.sha256 || typeof candidate.archiveSize !== 'number') {
    return false;
  }
  return (
    pinned.remoteMetadata.version === candidate.version &&
    pinned.remoteMetadata.sha256.toLowerCase() === candidate.sha256.toLowerCase() &&
    pinned.remoteMetadata.archiveSize === candidate.archiveSize
  );
}
