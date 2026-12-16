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
export const PINNED_TEMPLATE_COMMIT_SHA = '35554492d2a232be522a11040412a88628686f2b';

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
    "id": "egg-js",
    "aliases": [
      "egg",
      "eggjs",
      "egg-starter"
    ],
    "name": "Egg.js (JavaScript)",
    "title": "Egg.js Enterprise MVC API (JavaScript)",
    "description": "Egg.js 3 MVC backend with convention-based routing, controllers, and single-process WebContainer startup.",
    "kind": "starter",
    "framework": "egg",
    "language": "JavaScript",
    "languageVariant": "Node.js CommonJS",
    "variants": [
      "JavaScript"
    ],
    "variantGroup": "egg",
    "category": "plain",
    "categories": [
      "Backend"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "app/router.js",
    "dependencies": {
      "egg": "^3.34.0"
    },
    "devDependencies": {},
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
    "icon": "egg",
    "iconKey": "server",
    "badge": "Experimental · Web Server",
    "tags": [
      "egg",
      "eggjs",
      "mvc",
      "koa",
      "api",
      "javascript",
      "backend"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Experimental: starts Egg 3 via single-process egg.start() to avoid multi-worker cluster forks inside browser WebContainer.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/egg-js/1.0.0/egg-js.zip",
      "manifestPath": "templates/egg-js/1.0.0/manifest.json",
      "sha256": "491a6ab16560e8934d4897d85febf2423ffc49992a43d592b915696839c88578",
      "archiveSize": 40457,
      "uncompressedSize": 153312,
      "fileCount": 10,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "express-starter",
    "aliases": [
      "express",
      "express-js",
      "express-rest-api"
    ],
    "name": "Express.js (JavaScript)",
    "title": "Express.js REST API (JavaScript)",
    "description": "Modular Express 4 REST API with CORS, JSON routes, in-memory data, and interactive API docs.",
    "kind": "starter",
    "framework": "express",
    "language": "JavaScript",
    "languageVariant": "Node.js ESM",
    "variants": [
      "JavaScript",
      "TypeScript"
    ],
    "variantGroup": "express",
    "category": "plain",
    "categories": [
      "Popular",
      "Backend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "ready",
    "verificationStatus": "verified",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "server.js",
    "dependencies": {
      "cors": "^2.8.5",
      "express": "^4.21.2"
    },
    "devDependencies": {},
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
    "icon": "express",
    "iconKey": "server",
    "badge": "Verified · Web Server",
    "tags": [
      "express",
      "expressjs",
      "rest",
      "api",
      "node",
      "javascript",
      "backend"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Verified in browser WebContainer: runs Express 4 HTTP server on port 3000 with live API explorer.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/express-starter/1.0.0/express-starter.zip",
      "manifestPath": "templates/express-starter/1.0.0/manifest.json",
      "sha256": "07c8788a16ce2b00a1d40dec0617477462668fec32c5852a606488e4baad2342",
      "archiveSize": 11826,
      "uncompressedSize": 37687,
      "fileCount": 7,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "express-ts",
    "aliases": [
      "express-typescript"
    ],
    "name": "Express.js (TypeScript)",
    "title": "Express.js REST API (TypeScript)",
    "description": "Type-safe Express 4 REST API with TypeScript, tsx watch reload, and interactive API docs.",
    "kind": "starter",
    "framework": "express",
    "language": "TypeScript",
    "languageVariant": "TypeScript + Node.js",
    "variants": [
      "JavaScript",
      "TypeScript"
    ],
    "variantGroup": "express",
    "category": "plain",
    "categories": [
      "Backend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/server.ts",
    "dependencies": {
      "cors": "^2.8.5",
      "express": "^4.21.2"
    },
    "devDependencies": {
      "@types/cors": "^2.8.17",
      "@types/express": "^4.17.21",
      "@types/node": "^22.10.0",
      "tsx": "^4.19.2",
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": false,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 3000,
      "executionKind": "web-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "express",
    "iconKey": "server",
    "badge": "Experimental · Web Server",
    "tags": [
      "express",
      "expressjs",
      "typescript",
      "rest",
      "api",
      "node",
      "backend"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Experimental: configured for Express 4 + tsx watch on port 3000 in WebContainer.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/express-ts/1.0.0/express-ts.zip",
      "manifestPath": "templates/express-ts/1.0.0/manifest.json",
      "sha256": "98b0472c0b45204f12c7166869ccef0d32bd8ccce154596282c7801667c3448a",
      "archiveSize": 16568,
      "uncompressedSize": 59562,
      "fileCount": 8,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "feathers-ts",
    "aliases": [
      "feathers",
      "feathersjs",
      "feathers-starter"
    ],
    "name": "FeathersJS (TypeScript)",
    "title": "FeathersJS v5 Service API (TypeScript)",
    "description": "FeathersJS v5 (Dove) service-oriented REST API with Koa transport, in-memory service, and TypeScript.",
    "kind": "starter",
    "framework": "feathers",
    "language": "TypeScript",
    "languageVariant": "TypeScript + Feathers v5",
    "variants": [
      "TypeScript"
    ],
    "variantGroup": "feathers",
    "category": "plain",
    "categories": [
      "Backend"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/app.ts",
    "dependencies": {
      "@feathersjs/errors": "^5.0.31",
      "@feathersjs/feathers": "^5.0.31",
      "@feathersjs/koa": "^5.0.31",
      "@feathersjs/memory": "^5.0.31"
    },
    "devDependencies": {
      "@types/node": "^22.10.0",
      "tsx": "^4.19.2",
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": false,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 3000,
      "executionKind": "web-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "feathers",
    "iconKey": "server",
    "badge": "Experimental · Web Server",
    "tags": [
      "feathers",
      "feathersjs",
      "koa",
      "rest",
      "services",
      "typescript",
      "backend"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Experimental: configured for FeathersJS v5 Koa REST transport on port 3000 with @feathersjs/memory.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/feathers-ts/1.0.0/feathers-ts.zip",
      "manifestPath": "templates/feathers-ts/1.0.0/manifest.json",
      "sha256": "711e545256cce6ea260396657405b067f8bfb65c9f00fd22ce56fe402cdc35ec",
      "archiveSize": 23380,
      "uncompressedSize": 88969,
      "fileCount": 7,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "graphql-ts",
    "aliases": [
      "graphql",
      "graphql-api",
      "graphql-yoga"
    ],
    "name": "GraphQL API (TypeScript)",
    "title": "GraphQL Yoga API Server (TypeScript)",
    "description": "Type-safe GraphQL API server powered by GraphQL Yoga 5 with queries, mutations, and interactive explorer.",
    "kind": "starter",
    "framework": "graphql",
    "language": "TypeScript",
    "languageVariant": "TypeScript + GraphQL",
    "variants": [
      "TypeScript"
    ],
    "variantGroup": "graphql",
    "category": "plain",
    "categories": [
      "Backend"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/server.ts",
    "dependencies": {
      "graphql": "^16.10.0",
      "graphql-yoga": "^5.10.1"
    },
    "devDependencies": {
      "@types/node": "^22.10.0",
      "tsx": "^4.19.2",
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": false,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 3000,
      "executionKind": "web-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "graphql",
    "iconKey": "webhook",
    "badge": "Experimental · Web Server",
    "tags": [
      "graphql",
      "graphql-yoga",
      "api",
      "schema",
      "typescript",
      "backend"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Experimental: configured for GraphQL Yoga 5 HTTP server on port 3000; individual browser verification pending.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/graphql-ts/1.0.0/graphql-ts.zip",
      "manifestPath": "templates/graphql-ts/1.0.0/manifest.json",
      "sha256": "5f12653e19f086ff66d1eec2db27ee63349d1db519f597093f42bca21ab39fb1",
      "archiveSize": 10753,
      "uncompressedSize": 38958,
      "fileCount": 7,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "h3-ts",
    "aliases": [
      "h3",
      "h3-starter"
    ],
    "name": "H3 (TypeScript)",
    "title": "UnJS H3 HTTP Server (TypeScript)",
    "description": "Minimal high-performance UnJS H3 HTTP server with typed router, event handlers, and Node HTTP adapter.",
    "kind": "starter",
    "framework": "h3",
    "language": "TypeScript",
    "languageVariant": "TypeScript + UnJS H3",
    "variants": [
      "TypeScript"
    ],
    "variantGroup": "h3",
    "category": "plain",
    "categories": [
      "Popular",
      "Backend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "ready",
    "verificationStatus": "verified",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/server.ts",
    "dependencies": {
      "h3": "^1.15.11"
    },
    "devDependencies": {
      "@types/node": "^22.10.0",
      "tsx": "^4.19.2",
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": false,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 3000,
      "executionKind": "web-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "h3",
    "iconKey": "zap",
    "badge": "Verified · Web Server",
    "tags": [
      "h3",
      "unjs",
      "http",
      "api",
      "typescript",
      "backend"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Verified in browser WebContainer: runs UnJS H3 v1 + Node HTTP adapter with tsx watch on port 3000.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/h3-ts/1.0.0/h3-ts.zip",
      "manifestPath": "templates/h3-ts/1.0.0/manifest.json",
      "sha256": "fe1cc68e1205ad3a5b5f313b0011f57465fa1688bcdaf63873b2a7214e371781",
      "archiveSize": 8158,
      "uncompressedSize": 26052,
      "fileCount": 6,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "json-graphql-server",
    "aliases": [
      "json-graphql",
      "mock-graphql-api"
    ],
    "name": "JSON GraphQL Server",
    "title": "JSON GraphQL Server Mock API",
    "description": "Instant GraphQL schema & CRUD resolvers generated from db.json using json-graphql-server.",
    "kind": "starter",
    "framework": "json-graphql-server",
    "language": "JavaScript",
    "languageVariant": "JavaScript + GraphQL",
    "variants": [
      "JavaScript"
    ],
    "variantGroup": "json-graphql-server",
    "category": "plain",
    "categories": [
      "Backend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "server.js",
    "dependencies": {
      "cors": "^2.8.5",
      "express": "^5.2.1",
      "json-graphql-server": "^3.3.2"
    },
    "devDependencies": {},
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
    "icon": "json-graphql-server",
    "iconKey": "database",
    "badge": "Experimental · Web Server",
    "tags": [
      "json-graphql-server",
      "graphql",
      "mock",
      "json",
      "api",
      "backend"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Experimental: wraps json-graphql-server middleware on /graphql with a self-contained root explorer on port 3000.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/json-graphql-server/1.0.0/json-graphql-server.zip",
      "manifestPath": "templates/json-graphql-server/1.0.0/manifest.json",
      "sha256": "4fa14c41d97c7130c77a39eaba50a2b736f8b009d2bde4aeaac2c7eca2886f33",
      "archiveSize": 15131,
      "uncompressedSize": 52950,
      "fileCount": 6,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "json-server",
    "aliases": [
      "json-server-starter",
      "mock-rest-api"
    ],
    "name": "JSON Server",
    "title": "JSON Server Mock REST API",
    "description": "Zero-code REST API powered by json-server 0.17 and db.json with live file watching and CRUD routes.",
    "kind": "starter",
    "framework": "json-server",
    "language": "JavaScript",
    "languageVariant": "JSON + CLI",
    "variants": [
      "JavaScript"
    ],
    "variantGroup": "json-server",
    "category": "plain",
    "categories": [
      "Backend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "db.json",
    "dependencies": {
      "json-server": "0.17.4"
    },
    "devDependencies": {},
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
    "icon": "json-server",
    "iconKey": "database",
    "badge": "Experimental · Web Server",
    "tags": [
      "json-server",
      "mock",
      "rest",
      "api",
      "json",
      "backend"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Experimental: runs stable json-server 0.17.4 watching db.json on port 3000 in WebContainer.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/json-server/1.0.0/json-server.zip",
      "manifestPath": "templates/json-server/1.0.0/manifest.json",
      "sha256": "83b460f3c723c53fda52eb193ecb046e04886d2a6a01cb41c4c8192e16b486dd",
      "archiveSize": 15036,
      "uncompressedSize": 52860,
      "fileCount": 5,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "koa-js",
    "aliases": [
      "koa",
      "koa-starter"
    ],
    "name": "Koa.js (JavaScript)",
    "title": "Koa 2 Middleware API (JavaScript)",
    "description": "Lightweight Koa 2 HTTP API with @koa/router, CORS, body parsing, and interactive root docs.",
    "kind": "starter",
    "framework": "koa",
    "language": "JavaScript",
    "languageVariant": "Node.js ESM",
    "variants": [
      "JavaScript"
    ],
    "variantGroup": "koa",
    "category": "plain",
    "categories": [
      "Backend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "server.js",
    "dependencies": {
      "@koa/cors": "^5.0.0",
      "@koa/router": "^13.0.1",
      "koa": "^2.15.3",
      "koa-bodyparser": "^4.4.1"
    },
    "devDependencies": {},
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
    "icon": "koa",
    "iconKey": "server",
    "badge": "Experimental · Web Server",
    "tags": [
      "koa",
      "koajs",
      "router",
      "middleware",
      "api",
      "javascript",
      "backend"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Experimental: configured for Koa 2 HTTP server on port 3000; individual browser verification pending.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/koa-js/1.0.0/koa-js.zip",
      "manifestPath": "templates/koa-js/1.0.0/manifest.json",
      "sha256": "bbe9b54f202d864e2ef3eba9876d91e0166756392f160839c59fe5b71d592428",
      "archiveSize": 12255,
      "uncompressedSize": 40400,
      "fileCount": 6,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "nestjs-ts",
    "aliases": [
      "nestjs",
      "nest",
      "nestjs-starter"
    ],
    "name": "NestJS (TypeScript)",
    "title": "NestJS 10 Modular API (TypeScript)",
    "description": "Structured NestJS 10 backend with dependency injection, controllers, services, and TypeScript compilation.",
    "kind": "starter",
    "framework": "nestjs",
    "language": "TypeScript",
    "languageVariant": "TypeScript + Decorators",
    "variants": [
      "TypeScript"
    ],
    "variantGroup": "nestjs",
    "category": "plain",
    "categories": [
      "Popular",
      "Backend"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "ready",
    "verificationStatus": "verified",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/main.ts",
    "dependencies": {
      "@nestjs/common": "^10.4.15",
      "@nestjs/core": "^10.4.15",
      "@nestjs/platform-express": "^10.4.15",
      "reflect-metadata": "^0.2.2",
      "rxjs": "^7.8.1"
    },
    "devDependencies": {
      "@types/express": "^4.17.21",
      "@types/node": "^22.10.0",
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 3000,
      "executionKind": "web-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "nestjs",
    "iconKey": "server",
    "badge": "Verified · Web Server",
    "tags": [
      "nestjs",
      "nest",
      "typescript",
      "decorators",
      "di",
      "api",
      "backend"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Verified in browser WebContainer: compiles TypeScript with decorator metadata (tsc) and boots NestJS Express adapter on port 3000.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/nestjs-ts/1.0.0/nestjs-ts.zip",
      "manifestPath": "templates/nestjs-ts/1.0.0/manifest.json",
      "sha256": "238189b634bfc427d1ab60144f68c37dd41a6d256c3e8dd91be8e39ef0311a1f",
      "archiveSize": 19492,
      "uncompressedSize": 64404,
      "fileCount": 9,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "nitro-ts",
    "aliases": [
      "nitro",
      "nitropack",
      "nitro-starter"
    ],
    "name": "Nitro (TypeScript)",
    "title": "UnJS Nitro Server Engine (TypeScript)",
    "description": "File-routed UnJS Nitro 2 TypeScript server with auto-imported H3 handlers, HMR dev server, and API routes.",
    "kind": "starter",
    "framework": "nitro",
    "language": "TypeScript",
    "languageVariant": "TypeScript + Nitro",
    "variants": [
      "TypeScript"
    ],
    "variantGroup": "nitro",
    "category": "plain",
    "categories": [
      "Backend"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "server/routes/index.ts",
    "dependencies": {
      "nitropack": "^2.10.4"
    },
    "devDependencies": {
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 3000,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "nitro",
    "iconKey": "zap",
    "badge": "Experimental · Dev Server",
    "tags": [
      "nitro",
      "nitropack",
      "unjs",
      "h3",
      "typescript",
      "api",
      "backend"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: uses nitropack v2 dev server with Rollup/esbuild bundling inside WebContainer.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/nitro-ts/1.0.0/nitro-ts.zip",
      "manifestPath": "templates/nitro-ts/1.0.0/manifest.json",
      "sha256": "7fa21a2d45e96091e49598c281293fcb282be3bc12288a59b0d83706cb8981c3",
      "archiveSize": 42623,
      "uncompressedSize": 164169,
      "fileCount": 9,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "gsap-nextjs",
    "aliases": [
      "gsap-next",
      "gsap-nextjs-starter"
    ],
    "name": "GSAP + Next.js",
    "title": "GSAP Motion Studio (Next.js 16 App Router)",
    "description": "GSAP 3.15 + @gsap/react starter for Next.js 16 App Router with SSR-safe client initialization, timelines, stagger grids, ScrollTrigger, matchMedia, and automatic cleanup.",
    "kind": "starter",
    "framework": "nextjs",
    "language": "TypeScript",
    "languageVariant": "Next.js 16 + TypeScript + GSAP",
    "variants": [
      "React",
      "Vue 3",
      "Svelte",
      "Next.js",
      "Nuxt 3",
      "SvelteKit"
    ],
    "variantGroup": "gsap",
    "category": "nextjs",
    "categories": [
      "Creative",
      "Fullstack",
      "Frontend"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "MIT (Starter Code) + GSAP Standard License",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "react",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "app/components/GsapShowcase.tsx",
    "dependencies": {
      "@gsap/react": "^2.1.2",
      "@next/swc-wasm-nodejs": "16.4.4",
      "gsap": "^3.15.1",
      "next": "16.4.4",
      "react": "^19.0.0",
      "react-dom": "^19.0.0"
    },
    "devDependencies": {
      "@types/node": "^22.0.0",
      "@types/react": "^19.0.0",
      "@types/react-dom": "^19.0.0",
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 3000,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "gsap",
    "iconKey": "gsap",
    "badge": "Experimental · GSAP + Next.js",
    "tags": [
      "gsap",
      "scrolltrigger",
      "nextjs",
      "ssr",
      "react",
      "animation",
      "creative"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: Next.js 16.4.4 App Router with Webpack, @next/swc-wasm-nodejs, and client-only GSAP initialization ('use client') on port 3000; browser WebContainer smoke pending.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/gsap-nextjs/1.0.0/gsap-nextjs.zip",
      "manifestPath": "templates/gsap-nextjs/1.0.0/manifest.json",
      "sha256": "b17890f08812c7237237a57290ddc1d68f835fe3fe946af7db41736498379ff8",
      "archiveSize": 13621,
      "uncompressedSize": 47602,
      "fileCount": 11,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "gsap-nuxt",
    "aliases": [
      "gsap-nuxt3",
      "gsap-nuxt-starter"
    ],
    "name": "GSAP + Nuxt 3",
    "title": "GSAP Motion Studio (Nuxt 3 + Vue 3)",
    "description": "GSAP 3.15 starter for Nuxt 3 with SSR-safe client initialization, timelines, stagger grids, ScrollTrigger, matchMedia responsiveness, and unmount cleanup.",
    "kind": "starter",
    "framework": "nuxt",
    "language": "TypeScript",
    "languageVariant": "Nuxt 3 + Vue 3 + GSAP",
    "variants": [
      "React",
      "Vue 3",
      "Svelte",
      "Next.js",
      "Nuxt 3",
      "SvelteKit"
    ],
    "variantGroup": "gsap",
    "category": "vue",
    "categories": [
      "Creative",
      "Fullstack",
      "Frontend"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "MIT (Starter Code) + GSAP Standard License",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "vue",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "pages/index.vue",
    "dependencies": {
      "gsap": "^3.15.1",
      "nuxt": "^3.21.11",
      "vue": "^3.5.13",
      "vue-router": "^4.5.0"
    },
    "devDependencies": {},
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 3000,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "gsap",
    "iconKey": "gsap",
    "badge": "Experimental · GSAP + Nuxt 3",
    "tags": [
      "gsap",
      "scrolltrigger",
      "nuxt",
      "nuxt3",
      "ssr",
      "vue",
      "creative"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: Nuxt 3.21.x with Nitro dev server on port 3000 and client-only GSAP initialization inside onMounted; browser WebContainer smoke pending.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/gsap-nuxt/1.0.0/gsap-nuxt.zip",
      "manifestPath": "templates/gsap-nuxt/1.0.0/manifest.json",
      "sha256": "e4cd17284b99eecb1106d10993250b2f60eeea7fc40d77b5d7d3f1715eb21c6b",
      "archiveSize": 85146,
      "uncompressedSize": 371377,
      "fileCount": 8,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "gsap-react",
    "aliases": [
      "gsap",
      "gsap-react-starter"
    ],
    "name": "GSAP + React",
    "title": "GSAP Motion Studio (React + TypeScript)",
    "description": "GSAP 3.15 + @gsap/react starter featuring sequenced timelines, stagger grids, ScrollTrigger panels, responsive matchMedia, reduced-motion handling, and automatic context cleanup.",
    "kind": "starter",
    "framework": "react-vite",
    "language": "TypeScript",
    "languageVariant": "React 18 + TypeScript + GSAP",
    "variants": [
      "React",
      "Vue 3",
      "Svelte",
      "Next.js",
      "Nuxt 3",
      "SvelteKit"
    ],
    "variantGroup": "gsap",
    "category": "react",
    "categories": [
      "Creative",
      "Popular",
      "Frontend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "license": "MIT (Starter Code) + GSAP Standard License",
    "supportStatus": "ready",
    "verificationStatus": "verified",
    "runtimeType": "webcontainer",
    "projectType": "react",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/App.tsx",
    "dependencies": {
      "@gsap/react": "^2.1.2",
      "gsap": "^3.15.1",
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
    "icon": "gsap",
    "iconKey": "gsap",
    "badge": "Verified · GSAP + Vite",
    "tags": [
      "gsap",
      "scrolltrigger",
      "animation",
      "timeline",
      "react",
      "typescript",
      "creative"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Runs GSAP 3.15 + @gsap/react + ScrollTrigger on Vite dev server (port 5173) with useGSAP scope cleanup, matchMedia responsiveness, and prefers-reduced-motion support.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/gsap-react/1.0.0/gsap-react.zip",
      "manifestPath": "templates/gsap-react/1.0.0/manifest.json",
      "sha256": "80545b3952831a46090e4d9ee9b64fc368e9c1f17f7eb1a6d323114f3da48ed0",
      "archiveSize": 18852,
      "uncompressedSize": 72021,
      "fileCount": 10,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "gsap-svelte",
    "aliases": [
      "gsap-svelte5",
      "gsap-svelte-starter"
    ],
    "name": "GSAP + Svelte",
    "title": "GSAP Motion Studio (Svelte 5 + TypeScript)",
    "description": "GSAP 3.15 + Svelte 5 starter with sequenced timelines, stagger grids, ScrollTrigger panels, responsive matchMedia, reduced-motion handling, and onMount context cleanup.",
    "kind": "starter",
    "framework": "svelte",
    "language": "TypeScript",
    "languageVariant": "Svelte 5 + TypeScript + GSAP",
    "variants": [
      "React",
      "Vue 3",
      "Svelte",
      "Next.js",
      "Nuxt 3",
      "SvelteKit"
    ],
    "variantGroup": "gsap",
    "category": "plain",
    "categories": [
      "Creative",
      "Frontend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "license": "MIT (Starter Code) + GSAP Standard License",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/App.svelte",
    "dependencies": {
      "gsap": "^3.15.1"
    },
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
    "icon": "gsap",
    "iconKey": "gsap",
    "badge": "Experimental · GSAP + Svelte",
    "tags": [
      "gsap",
      "scrolltrigger",
      "animation",
      "svelte",
      "svelte5",
      "typescript",
      "creative"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: configured for Vite + Svelte 5 + GSAP 3.15 (port 5173) with onMount gsap.context() cleanup; browser WebContainer smoke pending.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/gsap-svelte/1.0.0/gsap-svelte.zip",
      "manifestPath": "templates/gsap-svelte/1.0.0/manifest.json",
      "sha256": "06fdb55657f35c0e175125432d10e9442a950ecd9d908a832a88e0edeb4b8660",
      "archiveSize": 14983,
      "uncompressedSize": 54740,
      "fileCount": 10,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "gsap-sveltekit",
    "aliases": [
      "gsap-svelte-kit",
      "gsap-sveltekit-starter"
    ],
    "name": "GSAP + SvelteKit",
    "title": "GSAP Motion Studio (SvelteKit 2 + Svelte 5)",
    "description": "GSAP 3.15 starter for SvelteKit 2 + Svelte 5 with SSR-safe $app/environment initialization, timelines, stagger grids, ScrollTrigger, matchMedia, and route cleanup.",
    "kind": "starter",
    "framework": "sveltekit",
    "language": "TypeScript",
    "languageVariant": "SvelteKit 2 + Svelte 5 + GSAP",
    "variants": [
      "React",
      "Vue 3",
      "Svelte",
      "Next.js",
      "Nuxt 3",
      "SvelteKit"
    ],
    "variantGroup": "gsap",
    "category": "plain",
    "categories": [
      "Creative",
      "Fullstack",
      "Frontend"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "MIT (Starter Code) + GSAP Standard License",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/routes/+page.svelte",
    "dependencies": {
      "gsap": "^3.15.1"
    },
    "devDependencies": {
      "@sveltejs/adapter-auto": "^6.1.1",
      "@sveltejs/kit": "^2.20.2",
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
    "icon": "gsap",
    "iconKey": "gsap",
    "badge": "Experimental · GSAP + SvelteKit",
    "tags": [
      "gsap",
      "scrolltrigger",
      "sveltekit",
      "svelte",
      "ssr",
      "animation",
      "creative"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: SvelteKit 2 + Svelte 5 + GSAP 3.15 (port 5173) with client-only $app/environment initialization and onMount cleanup; browser WebContainer smoke pending.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/gsap-sveltekit/1.0.0/gsap-sveltekit.zip",
      "manifestPath": "templates/gsap-sveltekit/1.0.0/manifest.json",
      "sha256": "24b73ba40c22c11362f9218a3212592d5cc2215efb75da083596f44519fe1710",
      "archiveSize": 16242,
      "uncompressedSize": 60401,
      "fileCount": 9,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "gsap-vue",
    "aliases": [
      "gsap-vue3",
      "gsap-vue-starter"
    ],
    "name": "GSAP + Vue 3",
    "title": "GSAP Motion Studio (Vue 3 + TypeScript)",
    "description": "GSAP 3.15 + Vue 3 Composition API starter with sequenced timelines, stagger grids, ScrollTrigger, responsive matchMedia, reduced-motion handling, and unmount/HMR cleanup.",
    "kind": "starter",
    "framework": "vue-vite",
    "language": "TypeScript",
    "languageVariant": "Vue 3 + TypeScript + GSAP",
    "variants": [
      "React",
      "Vue 3",
      "Svelte",
      "Next.js",
      "Nuxt 3",
      "SvelteKit"
    ],
    "variantGroup": "gsap",
    "category": "vue",
    "categories": [
      "Creative",
      "Frontend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "license": "MIT (Starter Code) + GSAP Standard License",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "vue",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/App.vue",
    "dependencies": {
      "gsap": "^3.15.1",
      "vue": "^3.5.17"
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
    "icon": "gsap",
    "iconKey": "gsap",
    "badge": "Experimental · GSAP + Vue",
    "tags": [
      "gsap",
      "scrolltrigger",
      "animation",
      "vue",
      "vue3",
      "typescript",
      "creative"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: configured for Vite + Vue 3 + GSAP 3.15 (port 5173) with gsap.context() unmount/HMR cleanup; browser WebContainer smoke pending.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/gsap-vue/1.0.0/gsap-vue.zip",
      "manifestPath": "templates/gsap-vue/1.0.0/manifest.json",
      "sha256": "d50ea2eca854cc9376e22869f3e14a61c97cbb65bf91922638402ad24d82babf",
      "archiveSize": 14492,
      "uncompressedSize": 52278,
      "fileCount": 11,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "remotion-react-ts",
    "aliases": [
      "remotion",
      "remotion-starter",
      "remotion-ts"
    ],
    "name": "Remotion (React + TypeScript)",
    "title": "Remotion Video Composition Studio (React + TypeScript)",
    "description": "Programmatic video composition starter powered by Remotion and @remotion/player with multi-sequence timelines, spring typography, local media assets, and live browser preview.",
    "kind": "starter",
    "framework": "remotion",
    "language": "TypeScript",
    "languageVariant": "React 18 + TypeScript + Remotion",
    "variants": [
      "TypeScript"
    ],
    "variantGroup": "remotion",
    "category": "react",
    "categories": [
      "Creative",
      "Popular",
      "Frontend"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "Remotion License (Free for Individuals & Teams <= 3; Starter Code MIT)",
    "supportStatus": "ready",
    "verificationStatus": "verified",
    "runtimeType": "webcontainer",
    "projectType": "react",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/remotion/ShowcaseVideo.tsx",
    "dependencies": {
      "@remotion/player": "4.0.550",
      "react": "^18.3.1",
      "react-dom": "^18.3.1",
      "remotion": "4.0.550"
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
    "icon": "remotion",
    "iconKey": "remotion",
    "badge": "Verified · Browser Preview",
    "tags": [
      "remotion",
      "video",
      "motion",
      "timeline",
      "react",
      "typescript",
      "creative"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Runs interactive composition preview via @remotion/player on Vite dev server (port 5173). Native Remotion Studio bundling (@remotion/bundler) and headless Chromium / FFmpeg MP4 video export require a native Node.js environment outside browser WebContainers.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/remotion-react-ts/1.0.0/remotion-react-ts.zip",
      "manifestPath": "templates/remotion-react-ts/1.0.0/manifest.json",
      "sha256": "90ad9377b2036483ea9a75f06a3137c76949967c29a22a4e65ae0c69f6f7119e",
      "archiveSize": 22175,
      "uncompressedSize": 81522,
      "fileCount": 14,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "tresjs-vue",
    "aliases": [
      "tresjs",
      "tres",
      "vue-threejs",
      "tresjs-starter"
    ],
    "name": "TresJS (Vue 3 + Three.js)",
    "title": "TresJS 3D Scene Studio (Vue 3 + Three.js)",
    "description": "Interactive 3D creative starter powered by TresJS v5, Vue 3, and Three.js with lighting, orbit controls, delta-time animation, WebGL fallback, and reduced-motion support.",
    "kind": "starter",
    "framework": "tresjs",
    "language": "TypeScript",
    "languageVariant": "Vue 3 + TypeScript + Three.js",
    "variants": [
      "TypeScript"
    ],
    "variantGroup": "tresjs",
    "category": "vue",
    "categories": [
      "Creative",
      "Popular",
      "Frontend"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "ready",
    "verificationStatus": "verified",
    "runtimeType": "webcontainer",
    "projectType": "vue",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/App.vue",
    "dependencies": {
      "@tresjs/cientos": "^5.13.0",
      "@tresjs/core": "^5.12.0",
      "three": "^0.187.0",
      "vue": "^3.5.17"
    },
    "devDependencies": {
      "@types/three": "^0.187.0",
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
    "icon": "tresjs",
    "iconKey": "tresjs",
    "badge": "Verified · WebGL 3D",
    "tags": [
      "tresjs",
      "threejs",
      "webgl",
      "3d",
      "vue",
      "creative",
      "animation"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Runs TresJS v5 + Vue 3 + Three.js on Vite dev server (port 5173). Detects WebGL availability/context loss with graceful fallback UI and respects prefers-reduced-motion.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/tresjs-vue/1.0.0/tresjs-vue.zip",
      "manifestPath": "templates/tresjs-vue/1.0.0/manifest.json",
      "sha256": "d0a1519b6d289f2c08457c76ad55e147894f31ba832c5e6b5d1e967a276f0a46",
      "archiveSize": 19558,
      "uncompressedSize": 69054,
      "fileCount": 12,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "astro-blog",
    "aliases": [
      "astro-blog-starter"
    ],
    "name": "Astro Blog",
    "title": "Astro 5 Editorial Blog (MDX + RSS)",
    "description": "Content-first Astro 5 blog starter with typed content collections, MDX support, RSS feed, sitemap, and article metadata.",
    "kind": "starter",
    "framework": "astro",
    "language": "TypeScript",
    "languageVariant": "Astro 5 + MDX + RSS",
    "variants": [
      "Blog",
      "Portfolio",
      "Starlight Docs",
      "Basics",
      "Minimal"
    ],
    "variantGroup": "astro",
    "category": "plain",
    "categories": [
      "Docs/Blogs/Slides",
      "Frontend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/pages/index.astro",
    "dependencies": {
      "@astrojs/mdx": "^4.3.14",
      "@astrojs/rss": "^4.0.20",
      "@astrojs/sitemap": "^3.2.1",
      "astro": "^5.5.0"
    },
    "devDependencies": {},
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 4321,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "astro",
    "iconKey": "astro",
    "badge": "Experimental · WebContainer",
    "tags": [
      "astro",
      "blog",
      "mdx",
      "rss",
      "markdown"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Runs Astro 5 dev server on port 4321 with content collections, MDX articles, /rss.xml feed, and noop WebContainer image service.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/astro-blog/1.0.0/astro-blog.zip",
      "manifestPath": "templates/astro-blog/1.0.0/manifest.json",
      "sha256": "f4dc95d7b391ae903c728d59e7d2784250bd4d7323b53c01ca79ca2af614f425",
      "archiveSize": 55513,
      "uncompressedSize": 240274,
      "fileCount": 16,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "astro-portfolio",
    "aliases": [
      "astro-portfolio-starter"
    ],
    "name": "Astro Portfolio",
    "title": "Astro 5 Developer Portfolio",
    "description": "Responsive Astro 5 portfolio workspace featuring home showcase, project case studies, about page, and TypeScript data models.",
    "kind": "starter",
    "framework": "astro",
    "language": "TypeScript",
    "languageVariant": "Astro 5 + TypeScript",
    "variants": [
      "Portfolio",
      "Blog",
      "Starlight Docs",
      "Basics",
      "Minimal"
    ],
    "variantGroup": "astro",
    "category": "plain",
    "categories": [
      "Docs/Blogs/Slides",
      "Frontend",
      "Creative"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/pages/index.astro",
    "dependencies": {
      "astro": "^5.5.0"
    },
    "devDependencies": {},
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 4321,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "astro",
    "iconKey": "astro",
    "badge": "Experimental · WebContainer",
    "tags": [
      "astro",
      "portfolio",
      "showcase",
      "typescript"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Runs Astro 5 portfolio dev server on port 4321 with noop image service and responsive CSS layout.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/astro-portfolio/1.0.0/astro-portfolio.zip",
      "manifestPath": "templates/astro-portfolio/1.0.0/manifest.json",
      "sha256": "4cc3ff09eaecb2423073d20ffc7f18437b7b70a219e04f3923a1db7010f2e221",
      "archiveSize": 47533,
      "uncompressedSize": 204095,
      "fileCount": 13,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "astro-starlight",
    "aliases": [
      "starlight",
      "starlight-docs"
    ],
    "name": "Astro Starlight",
    "title": "Astro Starlight Documentation Site",
    "description": "Astro 5 Starlight documentation starter with sidebar navigation, expressive code blocks, MDX guides, and Pagefind production search.",
    "kind": "starter",
    "framework": "astro-starlight",
    "language": "TypeScript",
    "languageVariant": "Astro 5 + Starlight + MDX",
    "variants": [
      "Starlight Docs"
    ],
    "variantGroup": "astro",
    "category": "plain",
    "categories": [
      "Docs/Blogs/Slides",
      "Popular",
      "Fullstack"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "ready",
    "verificationStatus": "verified",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/content/docs/index.mdx",
    "dependencies": {
      "@astrojs/starlight": "^0.34.8",
      "astro": "^5.5.0"
    },
    "devDependencies": {},
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 4321,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "starlight",
    "iconKey": "starlight",
    "badge": "Verified · WebContainer",
    "tags": [
      "astro",
      "starlight",
      "docs",
      "mdx",
      "pagefind"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Runs Astro 5 + Starlight dev server on port 4321 with noop image service. Built-in Pagefind search index builds on `npm run build` (not active in dev server).",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/astro-starlight/1.0.0/astro-starlight.zip",
      "manifestPath": "templates/astro-starlight/1.0.0/manifest.json",
      "sha256": "72f60ed5fc5a3b31bb7721f5446d016307e62c633591e6d926d148c657ab76c1",
      "archiveSize": 56850,
      "uncompressedSize": 255028,
      "fileCount": 11,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "docusaurus-starter",
    "aliases": [
      "docusaurus",
      "docusaurus-docs"
    ],
    "name": "Docusaurus",
    "title": "Docusaurus 3 Documentation & Blog",
    "description": "Docusaurus 3 starter with sidebar docs, MDX pages, TypeScript config, syntax-highlighted code blocks, and blog.",
    "kind": "starter",
    "framework": "docusaurus",
    "language": "TypeScript",
    "languageVariant": "TypeScript + React + MDX",
    "variants": [
      "TypeScript"
    ],
    "variantGroup": "docusaurus",
    "category": "react",
    "categories": [
      "Docs/Blogs/Slides",
      "Popular",
      "Frontend"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "ready",
    "verificationStatus": "verified",
    "runtimeType": "webcontainer",
    "projectType": "react",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "docs/intro.md",
    "dependencies": {
      "@docusaurus/core": "3.10.2",
      "@docusaurus/preset-classic": "3.10.2",
      "@mdx-js/react": "^3.0.0",
      "clsx": "^2.1.1",
      "prism-react-renderer": "^2.4.1",
      "react": "^19.0.0",
      "react-dom": "^19.0.0"
    },
    "devDependencies": {
      "@docusaurus/module-type-aliases": "3.10.2",
      "@docusaurus/types": "3.10.2",
      "@types/react": "^19.0.0",
      "@types/react-dom": "^19.0.0",
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 3000,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "docusaurus",
    "iconKey": "docusaurus",
    "badge": "Verified · WebContainer",
    "tags": [
      "docusaurus",
      "docs",
      "mdx",
      "react",
      "blog"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Runs Docusaurus 3 Webpack dev server on port 3000 inside WebContainer. Site search plugins (e.g. Algolia DocSearch) require external credentials and are not bundled.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/docusaurus-starter/1.0.0/docusaurus-starter.zip",
      "manifestPath": "templates/docusaurus-starter/1.0.0/manifest.json",
      "sha256": "49173ec2de81c7e40ceab541cc4afc296b11304138c216e19d49d9b66d1936b2",
      "archiveSize": 141427,
      "uncompressedSize": 696398,
      "fileCount": 14,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "eleventy-starter",
    "aliases": [
      "eleventy",
      "11ty"
    ],
    "name": "Eleventy (11ty)",
    "title": "Eleventy 3 Static Site & Blog",
    "description": "Zero-client-JS Eleventy 3 starter with Nunjucks layouts, Markdown blog collections, and live reload server.",
    "kind": "starter",
    "framework": "eleventy",
    "language": "JavaScript",
    "languageVariant": "JavaScript + Nunjucks + Markdown",
    "variants": [
      "JavaScript"
    ],
    "variantGroup": "eleventy",
    "category": "plain",
    "categories": [
      "Docs/Blogs/Slides",
      "Frontend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/index.md",
    "dependencies": {},
    "devDependencies": {
      "@11ty/eleventy": "^3.1.8"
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
    "icon": "eleventy",
    "iconKey": "eleventy",
    "badge": "Experimental · WebContainer",
    "tags": [
      "eleventy",
      "11ty",
      "markdown",
      "nunjucks",
      "blog",
      "docs"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Runs Eleventy 3 dev server on port 8080 inside WebContainer with live template reload.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/eleventy-starter/1.0.0/eleventy-starter.zip",
      "manifestPath": "templates/eleventy-starter/1.0.0/manifest.json",
      "sha256": "7d2e05cd52f380f2f59bf3bc939bf1a4632146e6e2e0d94f194a74c92b72da82",
      "archiveSize": 18582,
      "uncompressedSize": 63162,
      "fileCount": 11,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "ladle-starter",
    "aliases": [
      "ladle",
      "ladle-stories"
    ],
    "name": "Ladle",
    "title": "Ladle React Component Workbench",
    "description": "Fast React component story explorer powered by Ladle and Vite with interactive controls and reusable TypeScript components.",
    "kind": "starter",
    "framework": "ladle",
    "language": "TypeScript",
    "languageVariant": "React 19 + TypeScript + Ladle",
    "variants": [
      "TypeScript"
    ],
    "variantGroup": "ladle",
    "category": "react",
    "categories": [
      "Docs/Blogs/Slides",
      "Frontend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "react",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/components/Button.stories.tsx",
    "dependencies": {
      "react": "^19.0.0",
      "react-dom": "^19.0.0"
    },
    "devDependencies": {
      "@ladle/react": "^5.1.1",
      "@types/react": "^19.0.0",
      "@types/react-dom": "^19.0.0",
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 61000,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "ladle",
    "iconKey": "ladle",
    "badge": "Experimental · WebContainer",
    "tags": [
      "ladle",
      "stories",
      "react",
      "components",
      "design-system"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Runs Ladle Vite workbench on port 61000 inside WebContainer for authoring isolated React component stories.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/ladle-starter/1.0.0/ladle-starter.zip",
      "manifestPath": "templates/ladle-starter/1.0.0/manifest.json",
      "sha256": "c10c02acb49cde9f2312b2b1edebbce0ce19a450da8a768f07805ca5d0246f9c",
      "archiveSize": 57094,
      "uncompressedSize": 256965,
      "fileCount": 10,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "slidev-starter",
    "aliases": [
      "slidev",
      "slides"
    ],
    "name": "Slidev",
    "title": "Slidev Presentation Deck (Markdown + Vue)",
    "description": "Developer presentation starter powered by Slidev with transitions, syntax-highlighted code blocks, Vue interactive slides, and presenter navigation.",
    "kind": "starter",
    "framework": "slidev",
    "language": "Markdown",
    "languageVariant": "Markdown + Vue 3 (Slidev)",
    "variants": [
      "Markdown + Vue"
    ],
    "variantGroup": "slidev",
    "category": "vue",
    "categories": [
      "Docs/Blogs/Slides",
      "Popular",
      "Creative"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "ready",
    "verificationStatus": "verified",
    "runtimeType": "webcontainer",
    "projectType": "vue",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "slides.md",
    "dependencies": {
      "@slidev/cli": "^51.8.2",
      "@slidev/theme-default": "^0.25.0",
      "vue": "^3.5.13"
    },
    "devDependencies": {},
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 3030,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "slidev",
    "iconKey": "slidev",
    "badge": "Verified · WebContainer",
    "tags": [
      "slidev",
      "slides",
      "presentation",
      "markdown",
      "vue"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Runs Slidev dev server on port 3030 inside WebContainer. PDF/PNG export via Playwright requires a headless Chromium binary outside the browser sandbox.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/slidev-starter/1.0.0/slidev-starter.zip",
      "manifestPath": "templates/slidev-starter/1.0.0/manifest.json",
      "sha256": "fc8c78b1e61aa31f87048485ee0a04ac6ba5b5567dbe8fdb8b9c2716e777d513",
      "archiveSize": 80507,
      "uncompressedSize": 342298,
      "fileCount": 6,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "vitepress-starter",
    "aliases": [
      "vitepress",
      "vitepress-docs"
    ],
    "name": "VitePress",
    "title": "VitePress Documentation Site (Vue + Vite)",
    "description": "VitePress starter with sidebar navigation, Markdown extensions, code highlighting, and built-in local search.",
    "kind": "starter",
    "framework": "vitepress",
    "language": "Markdown",
    "languageVariant": "Markdown + Vue 3 + VitePress",
    "variants": [
      "Markdown + Vue"
    ],
    "variantGroup": "vitepress",
    "category": "vue",
    "categories": [
      "Docs/Blogs/Slides",
      "Frontend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "vue",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "docs/index.md",
    "dependencies": {},
    "devDependencies": {
      "vitepress": "^1.6.4",
      "vue": "^3.5.13"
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
    "icon": "vitepress",
    "iconKey": "vitepress",
    "badge": "Experimental · WebContainer",
    "tags": [
      "vitepress",
      "vue",
      "docs",
      "markdown",
      "vite"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Runs VitePress Vite dev server on port 5173 inside WebContainer with native local MiniSearch enabled.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/vitepress-starter/1.0.0/vitepress-starter.zip",
      "manifestPath": "templates/vitepress-starter/1.0.0/manifest.json",
      "sha256": "b76f4ca3630116586d3ea8b18995d03790a84524e87a95563e43e6301eacbd14",
      "archiveSize": 22520,
      "uncompressedSize": 92740,
      "fileCount": 9,
      "trustVerifiedByPinnedManifest": true
    }
  },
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "id": "astro-minimal",
    "aliases": [
      "astro-min"
    ],
    "name": "Astro Minimal",
    "title": "Astro Minimal Starter",
    "description": "Minimal Astro 5 workspace with single-page entry, TypeScript strict config, and noop image service.",
    "kind": "starter",
    "framework": "astro",
    "language": "TypeScript",
    "languageVariant": "Astro + TypeScript",
    "variants": [
      "Minimal",
      "Basics"
    ],
    "variantGroup": "astro",
    "category": "plain",
    "categories": [
      "Fullstack",
      "Frontend"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/pages/index.astro",
    "dependencies": {
      "astro": "^5.4.2"
    },
    "devDependencies": {},
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 4321,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "astro",
    "iconKey": "astro",
    "badge": "Experimental · WebContainer",
    "tags": [
      "astro",
      "astro-minimal",
      "minimal",
      "fullstack"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Runs minimal Astro 5 dev server inside WebContainer on port 4321.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/astro-minimal/1.0.0/astro-minimal.zip",
      "manifestPath": "templates/astro-minimal/1.0.0/manifest.json",
      "sha256": "4ba6a14d9e3c110c4c5d0511e1de92ef2500add3c636ff80dc62b73209d879be",
      "archiveSize": 43896,
      "uncompressedSize": 198173,
      "fileCount": 7,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "astro-starter",
    "aliases": [
      "astro",
      "astro-basics"
    ],
    "name": "Astro Basics",
    "title": "Astro Basics (Islands & SSR)",
    "description": "Content-first Astro 5 starter with islands architecture, layouts, API JSON endpoint, and zero-JS defaults.",
    "kind": "starter",
    "framework": "astro",
    "language": "TypeScript",
    "languageVariant": "Astro + TypeScript",
    "variants": [
      "Basics",
      "Minimal"
    ],
    "variantGroup": "astro",
    "category": "plain",
    "categories": [
      "Popular",
      "Fullstack",
      "Frontend",
      "Docs/Blogs/Slides"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "ready",
    "verificationStatus": "verified",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/pages/index.astro",
    "dependencies": {
      "astro": "^5.4.2"
    },
    "devDependencies": {},
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 4321,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "astro",
    "iconKey": "astro",
    "badge": "Verified · WebContainer",
    "tags": [
      "astro",
      "astro-basics",
      "islands",
      "ssr",
      "fullstack"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Verified in browser WebContainer: runs Astro 5 dev server on port 4321 with noop image service and /api/health.json endpoint.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/astro-starter/1.0.0/astro-starter.zip",
      "manifestPath": "templates/astro-starter/1.0.0/manifest.json",
      "sha256": "85f7fa05ac12d6c3ebaeed82a413b7d4c8055bd2f8c041e71c066920a7c916a7",
      "archiveSize": 47244,
      "uncompressedSize": 203311,
      "fileCount": 13,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "nextjs-genuine-starter",
    "aliases": [
      "nextjs-starter",
      "nextjs",
      "nextjs-app-router"
    ],
    "name": "Next.js 16 App Router",
    "title": "Next.js 16 App Router (Node SSR)",
    "description": "Genuine Next.js 16 App Router starter with React Server Components, Client Hydration, and Route Handlers in WebContainer.",
    "kind": "starter",
    "framework": "nextjs",
    "language": "TypeScript",
    "languageVariant": "TypeScript + App Router",
    "variants": [
      "App Router",
      "Pages Router"
    ],
    "variantGroup": "nextjs",
    "category": "nextjs",
    "categories": [
      "Popular",
      "Fullstack"
    ],
    "difficulty": "advanced",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "ready",
    "verificationStatus": "verified",
    "runtimeType": "webcontainer",
    "projectType": "react",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "app/page.tsx",
    "dependencies": {
      "next": "16.4.4",
      "react": "^19.0.0",
      "react-dom": "^19.0.0",
      "@next/swc-wasm-nodejs": "16.4.4"
    },
    "devDependencies": {
      "@types/node": "^22.0.0",
      "@types/react": "^19.0.0",
      "@types/react-dom": "^19.0.0",
      "typescript": "^5.7.0"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 3000,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "nextjs",
    "iconKey": "nextjs",
    "badge": "Verified · Node SSR",
    "tags": [
      "nextjs",
      "ssr",
      "app-router",
      "webcontainer",
      "fullstack"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Verified in browser WebContainer: runs Next.js 16.4.4 App Router with Webpack, @next/swc-wasm-nodejs, RSC, hydration, and /api/health on port 3000.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/nextjs-genuine-starter/1.0.0/nextjs-genuine-starter.zip",
      "manifestPath": "templates/nextjs-genuine-starter/1.0.0/manifest.json",
      "sha256": "c47b3f395568dbe8ea2230d80e5cb665c50aa1d41f1fda9672e96f687913c24e",
      "archiveSize": 12306,
      "uncompressedSize": 42550,
      "fileCount": 12,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "nextjs-pages-router",
    "aliases": [
      "nextjs-pages",
      "next-pages"
    ],
    "name": "Next.js 16 Pages Router",
    "title": "Next.js 16 Pages Router (SSR & API Routes)",
    "description": "Genuine Next.js 16 Pages Router starter with getServerSideProps, client navigation, and /api/health endpoint.",
    "kind": "starter",
    "framework": "nextjs",
    "language": "TypeScript",
    "languageVariant": "TypeScript + Pages Router",
    "variants": [
      "Pages Router",
      "App Router"
    ],
    "variantGroup": "nextjs",
    "category": "nextjs",
    "categories": [
      "Fullstack"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "react",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "pages/index.tsx",
    "dependencies": {
      "next": "16.4.4",
      "react": "^19.0.0",
      "react-dom": "^19.0.0",
      "@next/swc-wasm-nodejs": "16.4.4"
    },
    "devDependencies": {
      "@types/node": "^22.0.0",
      "@types/react": "^19.0.0",
      "@types/react-dom": "^19.0.0",
      "typescript": "^5.7.0"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 3000,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "nextjs",
    "iconKey": "nextjs",
    "badge": "Experimental · Pages SSR",
    "tags": [
      "nextjs",
      "pages-router",
      "ssr",
      "api-routes",
      "fullstack"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: runs Next.js 16.4.4 Pages Router with Webpack and @next/swc-wasm-nodejs on port 3000.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/nextjs-pages-router/1.0.0/nextjs-pages-router.zip",
      "manifestPath": "templates/nextjs-pages-router/1.0.0/manifest.json",
      "sha256": "c6f3325bcc9660c84031629900875447b5baf6a8bc3211eb24dd56b62176cdd6",
      "archiveSize": 11406,
      "uncompressedSize": 39990,
      "fileCount": 12,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "nuxt-2",
    "aliases": [
      "nuxt2",
      "nuxt-legacy"
    ],
    "name": "Nuxt 2 (Legacy)",
    "title": "Nuxt 2 Legacy Reference (Edit Only)",
    "description": "Legacy Nuxt 2 (Vue 2, EOL) template preserved for code inspection and migration to Nuxt 3. Edit-only in GB Coder.",
    "kind": "starter",
    "framework": "nuxt",
    "language": "JavaScript",
    "languageVariant": "JavaScript + Vue 2 (EOL)",
    "variants": [
      "Nuxt 2 (Legacy)",
      "Nuxt 3"
    ],
    "variantGroup": "nuxt",
    "category": "plain",
    "categories": [
      "Fullstack"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "deprecated",
    "verificationStatus": "unsupported",
    "runtimeType": "webcontainer",
    "projectType": "vue",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "pages/index.vue",
    "dependencies": {
      "nuxt": "^2.18.1"
    },
    "devDependencies": {},
    "startupConfig": {
      "requiresInstall": false,
      "requiresBuildStep": false,
      "devCommand": null,
      "buildCommand": null,
      "testCommand": null,
      "defaultPort": null,
      "executionKind": "unsupported",
      "autoInstall": false,
      "autoStart": false
    },
    "icon": "nuxt",
    "iconKey": "nuxt",
    "badge": "Edit Only · Legacy EOL",
    "tags": [
      "nuxt",
      "nuxt2",
      "legacy",
      "vue2",
      "edit-only"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Nuxt 2 reached End-of-Life (June 2024) and relies on Webpack 4 and Node 14-18/OpenSSL legacy internals incompatible with WebContainer Node v22. Opened in edit-only mode; use Nuxt 3 for live preview.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/nuxt-2/1.0.0/nuxt-2.zip",
      "manifestPath": "templates/nuxt-2/1.0.0/manifest.json",
      "sha256": "6de368436afeaa6dc6efd3097a2d6b36f8fc72b00c8be6411e058cf9922a504e",
      "archiveSize": 146715,
      "uncompressedSize": 659656,
      "fileCount": 7,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "nuxt-3",
    "aliases": [
      "nuxt",
      "nuxt3",
      "nuxt-starter"
    ],
    "name": "Nuxt 3",
    "title": "Nuxt 3 Fullstack (Vue 3 + Nitro)",
    "description": "Nuxt 3 fullstack application with Vue 3 file-based pages, SSR, and Nitro server API routes.",
    "kind": "starter",
    "framework": "nuxt",
    "language": "TypeScript",
    "languageVariant": "TypeScript + Vue 3",
    "variants": [
      "Nuxt 3",
      "Nuxt 2 (Legacy)"
    ],
    "variantGroup": "nuxt",
    "category": "plain",
    "categories": [
      "Fullstack",
      "Frontend"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "vue",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "app.vue",
    "dependencies": {
      "nuxt": "^3.21.11",
      "vue": "^3.5.13",
      "vue-router": "^4.5.0"
    },
    "devDependencies": {},
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 3000,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "nuxt",
    "iconKey": "nuxt",
    "badge": "Experimental · Nuxt SSR",
    "tags": [
      "nuxt",
      "nuxt3",
      "vue",
      "nitro",
      "ssr",
      "fullstack"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: runs Nuxt 3.21.x with Nitro dev server on port 3000 inside WebContainer.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/nuxt-3/1.0.0/nuxt-3.zip",
      "manifestPath": "templates/nuxt-3/1.0.0/manifest.json",
      "sha256": "70673f513e90a42c32c72fae49fa86a6985d7b5958736683e31e5adc51be9055",
      "archiveSize": 83330,
      "uncompressedSize": 364360,
      "fileCount": 10,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "quasar-starter",
    "aliases": [
      "quasar",
      "quasar-vite"
    ],
    "name": "Quasar Framework",
    "title": "Quasar Framework v2 (Vue 3 + Vite)",
    "description": "Quasar v2 SPA/PWA/SSR-ready Vue 3 workspace powered by @quasar/app-vite and Material UI components.",
    "kind": "starter",
    "framework": "quasar",
    "language": "TypeScript",
    "languageVariant": "TypeScript + Vue 3 + Quasar",
    "variants": [
      "TypeScript"
    ],
    "variantGroup": "quasar",
    "category": "vue",
    "categories": [
      "Fullstack",
      "Frontend"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "vue",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/pages/IndexPage.vue",
    "dependencies": {
      "@quasar/extras": "^1.17.0",
      "quasar": "^2.17.7",
      "vue": "^3.5.13",
      "vue-router": "^4.5.0"
    },
    "devDependencies": {
      "@quasar/app-vite": "^2.6.2",
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": true,
      "requiresBuildStep": true,
      "devCommand": "npm run dev",
      "buildCommand": "npm run build",
      "testCommand": null,
      "defaultPort": 9000,
      "executionKind": "dev-server",
      "autoInstall": true,
      "autoStart": true
    },
    "icon": "quasar",
    "iconKey": "quasar",
    "badge": "Experimental · Quasar Vite",
    "tags": [
      "quasar",
      "vue",
      "vue3",
      "vite",
      "typescript",
      "fullstack"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: runs @quasar/app-vite dev server inside WebContainer on port 9000.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/quasar-starter/1.0.0/quasar-starter.zip",
      "manifestPath": "templates/quasar-starter/1.0.0/manifest.json",
      "sha256": "0879a3dda808ad51750a00dd7348f8cfd087a7218f0597c6fd693b69ac47d6aa",
      "archiveSize": 53956,
      "uncompressedSize": 234491,
      "fileCount": 13,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "remix-starter",
    "aliases": [
      "remix",
      "remix-vite"
    ],
    "name": "Remix (Vite + SSR)",
    "title": "Remix Fullstack Web Framework",
    "description": "Remix v2 with Vite SSR, typed route loaders, resource API route, and nested layouts.",
    "kind": "starter",
    "framework": "remix",
    "language": "TypeScript",
    "languageVariant": "TypeScript + React + Vite",
    "variants": [
      "TypeScript"
    ],
    "variantGroup": "remix",
    "category": "react",
    "categories": [
      "Fullstack",
      "Frontend"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "react",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "app/routes/_index.tsx",
    "dependencies": {
      "@remix-run/node": "^2.17.5",
      "@remix-run/react": "^2.17.5",
      "@remix-run/serve": "^2.17.5",
      "isbot": "^5.1.22",
      "react": "^18.3.1",
      "react-dom": "^18.3.1"
    },
    "devDependencies": {
      "@remix-run/dev": "^2.17.5",
      "@types/react": "^18.3.12",
      "@types/react-dom": "^18.3.5",
      "typescript": "^5.7.2",
      "vite": "^5.4.14",
      "vite-tsconfig-paths": "^5.1.4"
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
    "icon": "remix",
    "iconKey": "remix",
    "badge": "Experimental · Remix SSR",
    "tags": [
      "remix",
      "react",
      "vite",
      "ssr",
      "fullstack"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: runs Remix v2 Vite dev server with Node SSR and resource routes on port 5173.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/remix-starter/1.0.0/remix-starter.zip",
      "manifestPath": "templates/remix-starter/1.0.0/manifest.json",
      "sha256": "170fce1b9f0fd0b01ddea6dee24b57aedc2d06dc4fd921d62c2c01f2fd7cd0e1",
      "archiveSize": 75397,
      "uncompressedSize": 324889,
      "fileCount": 10,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "sveltekit-starter",
    "aliases": [
      "sveltekit",
      "svelte-kit"
    ],
    "name": "SvelteKit (Fullstack)",
    "title": "SvelteKit 2 Fullstack Starter",
    "description": "SvelteKit 2 + Svelte 5 fullstack app with SSR load functions, file-based routing, and +server.ts API endpoints.",
    "kind": "starter",
    "framework": "sveltekit",
    "language": "TypeScript",
    "languageVariant": "Svelte 5 + TypeScript",
    "variants": [
      "TypeScript"
    ],
    "variantGroup": "sveltekit",
    "category": "plain",
    "categories": [
      "Popular",
      "Fullstack",
      "Frontend"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "ready",
    "verificationStatus": "verified",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/routes/+page.svelte",
    "dependencies": {},
    "devDependencies": {
      "@sveltejs/adapter-auto": "^6.1.1",
      "@sveltejs/kit": "^2.20.2",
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
    "icon": "sveltekit",
    "iconKey": "sveltekit",
    "badge": "Verified · SvelteKit SSR",
    "tags": [
      "svelte",
      "sveltekit",
      "vite",
      "ssr",
      "fullstack"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Verified in browser WebContainer: runs SvelteKit 2 + Svelte 5 SSR (+page.server.ts), +server.ts API routes, and Vite HMR on port 5173.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/sveltekit-starter/1.0.0/sveltekit-starter.zip",
      "manifestPath": "templates/sveltekit-starter/1.0.0/manifest.json",
      "sha256": "f9345abbbf357b6c2a499169ae010d0f1903679bb07a07d39ec0a8fbf6a22e0e",
      "archiveSize": 15180,
      "uncompressedSize": 54348,
      "fileCount": 12,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "webcontainer-api-starter",
    "aliases": [
      "webcontainer-api",
      "webcontainer-starter"
    ],
    "name": "WebContainer API",
    "title": "WebContainer API Developer Starter",
    "description": "Developer starter for @webcontainer/api with COOP/COEP headers, mount/spawn SDK sample, and honest nested-runtime detection.",
    "kind": "starter",
    "framework": "webcontainer-api",
    "language": "TypeScript",
    "languageVariant": "TypeScript + @webcontainer/api",
    "variants": [
      "TypeScript"
    ],
    "variantGroup": "webcontainer-api",
    "category": "plain",
    "categories": [
      "Fullstack",
      "Vanilla",
      "Docs/Blogs/Slides"
    ],
    "difficulty": "advanced",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "webcontainer",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/main.ts",
    "dependencies": {
      "@webcontainer/api": "^1.6.4"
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
    "icon": "webcontainer",
    "iconKey": "webcontainer",
    "badge": "Experimental · Nested Boot Unsupported",
    "tags": [
      "webcontainer",
      "webcontainer-api",
      "wasm",
      "coop",
      "coep",
      "fullstack"
    ],
    "isOfficial": true,
    "requiresBuildStep": true,
    "runtimeNotes": "Experimental: Vite dev server runs in GB Coder, but booting a nested WebContainer inside GB Coder's active WebContainer preview iframe is unsupported. Export and run standalone on a COOP/COEP host (StackBlitz commercial license terms apply for production apps).",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/webcontainer-api-starter/1.0.0/webcontainer-api-starter.zip",
      "manifestPath": "templates/webcontainer-api-starter/1.0.0/manifest.json",
      "sha256": "74740b3b51f8f92f642789053111393f73427e24f2a8a63ae750d78baae7e29b",
      "archiveSize": 10932,
      "uncompressedSize": 39765,
      "fileCount": 9,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "nativescript-angular",
    "aliases": [
      "ns-ng",
      "ns-angular",
      "nativescript-ng"
    ],
    "name": "NativeScript (Angular)",
    "title": "NativeScript Mobile (Angular)",
    "description": "NativeScript 9 + Angular mobile starter with NativeScriptRouterModule, DI state service, and native iOS/Android views.",
    "kind": "starter",
    "framework": "nativescript",
    "language": "TypeScript",
    "languageVariant": "NativeScript 9 + Angular",
    "variants": [
      "JavaScript",
      "TypeScript",
      "Angular",
      "Vue",
      "Svelte",
      "React"
    ],
    "variantGroup": "nativescript-mobile",
    "category": "plain",
    "categories": [
      "Mobile/VR"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "Apache-2.0 / MIT",
    "supportStatus": "native_only",
    "verificationStatus": "unsupported",
    "runtimeType": "native-toolchain",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/app/home/home.component.ts",
    "dependencies": {
      "@angular/animations": "~22.0.0",
      "@angular/common": "~22.0.0",
      "@angular/compiler": "~22.0.0",
      "@angular/core": "~22.0.0",
      "@angular/forms": "~22.0.0",
      "@angular/platform-browser": "~22.0.0",
      "@angular/router": "~22.0.0",
      "@nativescript/angular": "~22.0.0",
      "@nativescript/core": "~9.1.0",
      "rxjs": "~7.8.0",
      "zone.js": "~0.16.0"
    },
    "devDependencies": {
      "@angular/compiler-cli": "~22.0.0",
      "@nativescript/types": "~9.0.0",
      "@nativescript/webpack": "~5.0.25",
      "@ngtools/webpack": "~22.0.0",
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": false,
      "requiresBuildStep": false,
      "devCommand": null,
      "buildCommand": null,
      "testCommand": null,
      "defaultPort": null,
      "executionKind": "unsupported",
      "autoInstall": false,
      "autoStart": false
    },
    "icon": "nativescript",
    "iconKey": "nativescript",
    "badge": "Native Only · Angular",
    "tags": [
      "nativescript",
      "angular",
      "mobile",
      "android",
      "ios",
      "typescript"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Native mobile Angular project (Edit-Only in browser). Requires local NativeScript CLI, Android SDK, or macOS + Xcode.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/nativescript-angular/1.0.0/nativescript-angular.zip",
      "manifestPath": "templates/nativescript-angular/1.0.0/manifest.json",
      "sha256": "e0ddedeeaeeef9efcec99c034bda127da247110710489e9e4b5be61ada6cbc63",
      "archiveSize": 48304,
      "uncompressedSize": 183028,
      "fileCount": 22,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "nativescript-js",
    "aliases": [
      "nativescript",
      "ns-js",
      "nativescript-javascript"
    ],
    "name": "NativeScript (JavaScript)",
    "title": "NativeScript Mobile (JavaScript)",
    "description": "NativeScript 9 mobile starter in plain JavaScript with XML views, Frame navigation, Observable state, and Android/iOS config.",
    "kind": "starter",
    "framework": "nativescript",
    "language": "JavaScript",
    "languageVariant": "NativeScript 9 + JavaScript",
    "variants": [
      "JavaScript",
      "TypeScript",
      "Angular",
      "Vue",
      "Svelte",
      "React"
    ],
    "variantGroup": "nativescript-mobile",
    "category": "plain",
    "categories": [
      "Mobile/VR"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "Apache-2.0 / MIT",
    "supportStatus": "native_only",
    "verificationStatus": "unsupported",
    "runtimeType": "native-toolchain",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "app/main-page.js",
    "dependencies": {
      "@nativescript/core": "~9.1.0",
      "@nativescript/theme": "^3.1.0"
    },
    "devDependencies": {
      "@nativescript/webpack": "~5.0.25"
    },
    "startupConfig": {
      "requiresInstall": false,
      "requiresBuildStep": false,
      "devCommand": null,
      "buildCommand": null,
      "testCommand": null,
      "defaultPort": null,
      "executionKind": "unsupported",
      "autoInstall": false,
      "autoStart": false
    },
    "icon": "nativescript",
    "iconKey": "nativescript",
    "badge": "Native Only · Mobile",
    "tags": [
      "nativescript",
      "mobile",
      "android",
      "ios",
      "javascript",
      "xml"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Native mobile project (Edit-Only in browser). Requires local NativeScript CLI, Android SDK (JDK + API 23+), or macOS + Xcode for native builds and simulators.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/nativescript-js/1.0.0/nativescript-js.zip",
      "manifestPath": "templates/nativescript-js/1.0.0/manifest.json",
      "sha256": "4accc76ede96dbe076f22fb602cd16b82728e0390a10f3a07ae77d9e7547fe78",
      "archiveSize": 45422,
      "uncompressedSize": 176979,
      "fileCount": 19,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "nativescript-react",
    "aliases": [
      "ns-react",
      "react-nativescript"
    ],
    "name": "NativeScript (React)",
    "title": "NativeScript Mobile (React NativeScript)",
    "description": "NativeScript mobile starter powered by react-nativescript and react-nativescript-navigation with React Context state.",
    "kind": "starter",
    "framework": "nativescript",
    "language": "TypeScript",
    "languageVariant": "NativeScript + React",
    "variants": [
      "JavaScript",
      "TypeScript",
      "Angular",
      "Vue",
      "Svelte",
      "React"
    ],
    "variantGroup": "nativescript-mobile",
    "category": "plain",
    "categories": [
      "Mobile/VR"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "Apache-2.0 / MIT",
    "supportStatus": "native_only",
    "verificationStatus": "unsupported",
    "runtimeType": "native-toolchain",
    "projectType": "react",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/components/ScreenOne.tsx",
    "dependencies": {
      "@nativescript/core": "~9.1.0",
      "react": "^18.2.0",
      "react-nativescript": "^5.0.0",
      "react-nativescript-navigation": "^5.0.0"
    },
    "devDependencies": {
      "@nativescript/types": "~9.0.0",
      "@nativescript/webpack": "~5.0.28",
      "@types/react": "npm:types-react-without-jsx-intrinsics@^18.0.17",
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": false,
      "requiresBuildStep": false,
      "devCommand": null,
      "buildCommand": null,
      "testCommand": null,
      "defaultPort": null,
      "executionKind": "unsupported",
      "autoInstall": false,
      "autoStart": false
    },
    "icon": "nativescript",
    "iconKey": "nativescript",
    "badge": "Native Only · React",
    "tags": [
      "nativescript",
      "react",
      "react-nativescript",
      "mobile",
      "android",
      "ios"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Native mobile React NativeScript project (Edit-Only in browser). Requires local NativeScript CLI, Android SDK, or macOS + Xcode.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/nativescript-react/1.0.0/nativescript-react.zip",
      "manifestPath": "templates/nativescript-react/1.0.0/manifest.json",
      "sha256": "a92f5003c5bc4e8b6668d82e4e814bdd9ec37dfdd0fc1fb220702618f0914c3d",
      "archiveSize": 46275,
      "uncompressedSize": 174827,
      "fileCount": 19,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "nativescript-svelte",
    "aliases": [
      "ns-svelte",
      "svelte-native"
    ],
    "name": "NativeScript (Svelte)",
    "title": "NativeScript Mobile (Svelte Native)",
    "description": "NativeScript mobile starter powered by @nativescript-community/svelte-native with Svelte stores, native UI tags, and screen navigation.",
    "kind": "starter",
    "framework": "nativescript",
    "language": "TypeScript",
    "languageVariant": "NativeScript + Svelte Native",
    "variants": [
      "JavaScript",
      "TypeScript",
      "Angular",
      "Vue",
      "Svelte",
      "React"
    ],
    "variantGroup": "nativescript-mobile",
    "category": "plain",
    "categories": [
      "Mobile/VR"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "Apache-2.0 / MIT",
    "supportStatus": "native_only",
    "verificationStatus": "unsupported",
    "runtimeType": "native-toolchain",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/App.svelte",
    "dependencies": {
      "@nativescript-community/svelte-native": "~1.0.30",
      "@nativescript/core": "~9.1.0"
    },
    "devDependencies": {
      "@nativescript-community/svelte-native-preprocessor": "^1.0.1",
      "@nativescript/types": "~9.0.0",
      "@nativescript/webpack": "~5.0.28",
      "@types/node": "^20.0.0",
      "svelte": "~4.2.20",
      "svelte-loader": "^3.2.4",
      "svelte-preprocess": "^6.0.3",
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": false,
      "requiresBuildStep": false,
      "devCommand": null,
      "buildCommand": null,
      "testCommand": null,
      "defaultPort": null,
      "executionKind": "unsupported",
      "autoInstall": false,
      "autoStart": false
    },
    "icon": "nativescript",
    "iconKey": "nativescript",
    "badge": "Native Only · Svelte",
    "tags": [
      "nativescript",
      "svelte",
      "svelte-native",
      "mobile",
      "android",
      "ios"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Native mobile Svelte Native project (Edit-Only in browser). Requires local NativeScript CLI, Android SDK, or macOS + Xcode.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/nativescript-svelte/1.0.0/nativescript-svelte.zip",
      "manifestPath": "templates/nativescript-svelte/1.0.0/manifest.json",
      "sha256": "62231afc721e6533ec054ab5a059d78b92b417c1b9feb9249d16c52907c77acd",
      "archiveSize": 45925,
      "uncompressedSize": 175855,
      "fileCount": 19,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "nativescript-ts",
    "aliases": [
      "ns-ts",
      "nativescript-typescript"
    ],
    "name": "NativeScript (TypeScript)",
    "title": "NativeScript Mobile (TypeScript)",
    "description": "NativeScript 9 TypeScript starter with typed Observable view models, XML layouts, Frame navigation, and native Android/iOS config.",
    "kind": "starter",
    "framework": "nativescript",
    "language": "TypeScript",
    "languageVariant": "NativeScript 9 + TypeScript",
    "variants": [
      "JavaScript",
      "TypeScript",
      "Angular",
      "Vue",
      "Svelte",
      "React"
    ],
    "variantGroup": "nativescript-mobile",
    "category": "plain",
    "categories": [
      "Mobile/VR"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "Apache-2.0 / MIT",
    "supportStatus": "native_only",
    "verificationStatus": "unsupported",
    "runtimeType": "native-toolchain",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/main-page.ts",
    "dependencies": {
      "@nativescript/core": "~9.1.0",
      "@nativescript/theme": "^3.1.0"
    },
    "devDependencies": {
      "@nativescript/types": "~9.0.0",
      "@nativescript/webpack": "~5.0.25",
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": false,
      "requiresBuildStep": false,
      "devCommand": null,
      "buildCommand": null,
      "testCommand": null,
      "defaultPort": null,
      "executionKind": "unsupported",
      "autoInstall": false,
      "autoStart": false
    },
    "icon": "nativescript",
    "iconKey": "nativescript",
    "badge": "Native Only · Mobile",
    "tags": [
      "nativescript",
      "mobile",
      "android",
      "ios",
      "typescript",
      "xml"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Native mobile project (Edit-Only in browser). Requires local NativeScript CLI, Android SDK (JDK + API 23+), or macOS + Xcode for native builds and simulators.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/nativescript-ts/1.0.0/nativescript-ts.zip",
      "manifestPath": "templates/nativescript-ts/1.0.0/manifest.json",
      "sha256": "737e0bb069ba81123ac04c627d2ddcad8b39c533c7131fe1ea4a4123a662e131",
      "archiveSize": 44206,
      "uncompressedSize": 166615,
      "fileCount": 21,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "nativescript-visionos-angular",
    "aliases": [
      "ns-vision-ng",
      "nativescript-visionos-ng"
    ],
    "name": "NativeScript + visionOS (Angular)",
    "title": "NativeScript visionOS (Angular)",
    "description": "NativeScript 9 + @nativescript/visionos + Angular starter with spatial SwiftUI lifecycle, router navigation, and reactive RxJS state.",
    "kind": "starter",
    "framework": "nativescript-visionos",
    "language": "TypeScript",
    "languageVariant": "visionOS + Angular",
    "variants": [
      "TypeScript",
      "Angular",
      "React",
      "SolidJS",
      "Svelte",
      "Vue"
    ],
    "variantGroup": "nativescript-visionos",
    "category": "plain",
    "categories": [
      "Mobile/VR"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "Apache-2.0 / MIT",
    "supportStatus": "native_only",
    "verificationStatus": "unsupported",
    "runtimeType": "native-toolchain",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/app/spatial/spatial.component.ts",
    "dependencies": {
      "@angular/animations": "~22.0.0",
      "@angular/common": "~22.0.0",
      "@angular/compiler": "~22.0.0",
      "@angular/core": "~22.0.0",
      "@angular/forms": "~22.0.0",
      "@angular/platform-browser": "~22.0.0",
      "@angular/router": "~22.0.0",
      "@nativescript/angular": "~22.0.0",
      "@nativescript/core": "~9.1.0",
      "@nativescript/visionos": "~9.1.1",
      "rxjs": "~7.8.0",
      "zone.js": "~0.16.0"
    },
    "devDependencies": {
      "@angular/compiler-cli": "~22.0.0",
      "@nativescript/types": "~9.0.0",
      "@nativescript/webpack": "~5.0.25",
      "@ngtools/webpack": "~22.0.0",
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": false,
      "requiresBuildStep": false,
      "devCommand": null,
      "buildCommand": null,
      "testCommand": null,
      "defaultPort": null,
      "executionKind": "unsupported",
      "autoInstall": false,
      "autoStart": false
    },
    "icon": "visionos",
    "iconKey": "visionos",
    "badge": "Native Only · visionOS",
    "tags": [
      "nativescript",
      "visionos",
      "angular",
      "spatial",
      "vision-pro",
      "vr"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Native Apple visionOS Angular project (Edit-Only in browser). Requires macOS, Xcode 15.2+, visionOS SDK, and NativeScript CLI 8.7+ (`ns run vision --no-hmr`).",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/nativescript-visionos-angular/1.0.0/nativescript-visionos-angular.zip",
      "manifestPath": "templates/nativescript-visionos-angular/1.0.0/manifest.json",
      "sha256": "67165783efa23092a2255e0558fb7a0d29eb53b8db922e1398e7c60937a2f991",
      "archiveSize": 47130,
      "uncompressedSize": 181705,
      "fileCount": 19,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "nativescript-visionos-react",
    "aliases": [
      "ns-vision-react"
    ],
    "name": "NativeScript + visionOS (React)",
    "title": "NativeScript visionOS (React)",
    "description": "NativeScript 9 + @nativescript/visionos + react-nativescript starter with spatial SwiftUI lifecycle and React navigation.",
    "kind": "starter",
    "framework": "nativescript-visionos",
    "language": "TypeScript",
    "languageVariant": "visionOS + React",
    "variants": [
      "TypeScript",
      "Angular",
      "React",
      "SolidJS",
      "Svelte",
      "Vue"
    ],
    "variantGroup": "nativescript-visionos",
    "category": "plain",
    "categories": [
      "Mobile/VR"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "Apache-2.0 / MIT",
    "supportStatus": "native_only",
    "verificationStatus": "unsupported",
    "runtimeType": "native-toolchain",
    "projectType": "react",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/components/SpatialHome.tsx",
    "dependencies": {
      "@nativescript/core": "~9.1.0",
      "@nativescript/visionos": "~9.1.1",
      "react": "^18.2.0",
      "react-nativescript": "^5.0.0",
      "react-nativescript-navigation": "^5.0.0"
    },
    "devDependencies": {
      "@nativescript/types": "~9.0.0",
      "@nativescript/webpack": "~5.0.25",
      "@types/react": "npm:types-react-without-jsx-intrinsics@^18.0.17",
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": false,
      "requiresBuildStep": false,
      "devCommand": null,
      "buildCommand": null,
      "testCommand": null,
      "defaultPort": null,
      "executionKind": "unsupported",
      "autoInstall": false,
      "autoStart": false
    },
    "icon": "visionos",
    "iconKey": "visionos",
    "badge": "Native Only · visionOS",
    "tags": [
      "nativescript",
      "visionos",
      "react",
      "spatial",
      "vision-pro",
      "vr"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Native Apple visionOS React project (Edit-Only in browser). Requires macOS, Xcode 15.2+, visionOS SDK, and NativeScript CLI 8.7+ (`ns run vision --no-hmr`).",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/nativescript-visionos-react/1.0.0/nativescript-visionos-react.zip",
      "manifestPath": "templates/nativescript-visionos-react/1.0.0/manifest.json",
      "sha256": "10592644159deacfb5bae479ca5400f7a303c6a76ddc0832226c157ac75b0733",
      "archiveSize": 46018,
      "uncompressedSize": 174636,
      "fileCount": 18,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "nativescript-visionos-solid",
    "aliases": [
      "ns-vision-solid"
    ],
    "name": "NativeScript + visionOS (SolidJS)",
    "title": "NativeScript visionOS (SolidJS)",
    "description": "NativeScript 9 + @nativescript/visionos + @nativescript-community/solid-js starter with dominative elements, Solid signals, and spatial SwiftUI scenes.",
    "kind": "starter",
    "framework": "nativescript-visionos",
    "language": "TypeScript",
    "languageVariant": "visionOS + SolidJS",
    "variants": [
      "TypeScript",
      "Angular",
      "React",
      "SolidJS",
      "Svelte",
      "Vue"
    ],
    "variantGroup": "nativescript-visionos",
    "category": "plain",
    "categories": [
      "Mobile/VR"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "Apache-2.0 / MIT",
    "supportStatus": "native_only",
    "verificationStatus": "unsupported",
    "runtimeType": "native-toolchain",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/routes/home.tsx",
    "dependencies": {
      "@nativescript-community/solid-js": "^2.0.0",
      "@nativescript/core": "~9.1.0",
      "@nativescript/visionos": "~9.1.1",
      "@solidjs/universal": "^2.0.0",
      "dominative": "^0.1.3",
      "solid-js": "^2.0.0",
      "undom-ng": "^1.1.2"
    },
    "devDependencies": {
      "@babel/core": "^7.24.4",
      "@babel/preset-env": "^7.24.4",
      "@babel/preset-typescript": "^7.24.1",
      "@nativescript-dom/core-types": "~1.0.32",
      "@nativescript-dom/solidjs-types": "~1.0.25",
      "@nativescript/types": "~9.0.0",
      "@nativescript/webpack": "~5.0.25",
      "@solidjs/babel-plugin": "^2.0.0",
      "babel-loader": "^9.1.3",
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": false,
      "requiresBuildStep": false,
      "devCommand": null,
      "buildCommand": null,
      "testCommand": null,
      "defaultPort": null,
      "executionKind": "unsupported",
      "autoInstall": false,
      "autoStart": false
    },
    "icon": "visionos",
    "iconKey": "visionos",
    "badge": "Native Only · visionOS",
    "tags": [
      "nativescript",
      "visionos",
      "solid",
      "solidjs",
      "dominative",
      "spatial",
      "vr"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Native Apple visionOS SolidJS project (Edit-Only in browser). Requires macOS, Xcode 15.2+, visionOS SDK, and NativeScript CLI 8.7+ (`ns run vision --no-hmr`).",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/nativescript-visionos-solid/1.0.0/nativescript-visionos-solid.zip",
      "manifestPath": "templates/nativescript-visionos-solid/1.0.0/manifest.json",
      "sha256": "1fc49eed8b7e5510ea44ebbd67952348912fa22f9e793387533e5815cef66021",
      "archiveSize": 57114,
      "uncompressedSize": 242920,
      "fileCount": 17,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "nativescript-visionos-svelte",
    "aliases": [
      "ns-vision-svelte"
    ],
    "name": "NativeScript + visionOS (Svelte)",
    "title": "NativeScript visionOS (Svelte Native)",
    "description": "NativeScript 9 + @nativescript/visionos + Svelte Native starter with SwiftUI window scenes, Svelte stores, and spatial navigation.",
    "kind": "starter",
    "framework": "nativescript-visionos",
    "language": "TypeScript",
    "languageVariant": "visionOS + Svelte",
    "variants": [
      "TypeScript",
      "Angular",
      "React",
      "SolidJS",
      "Svelte",
      "Vue"
    ],
    "variantGroup": "nativescript-visionos",
    "category": "plain",
    "categories": [
      "Mobile/VR"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "Apache-2.0 / MIT",
    "supportStatus": "native_only",
    "verificationStatus": "unsupported",
    "runtimeType": "native-toolchain",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/App.svelte",
    "dependencies": {
      "@nativescript-community/svelte-native": "~1.0.29",
      "@nativescript/core": "~9.1.0",
      "@nativescript/visionos": "~9.1.1"
    },
    "devDependencies": {
      "@nativescript-community/svelte-native-preprocessor": "^1.0.1",
      "@nativescript/types": "~9.0.0",
      "@nativescript/webpack": "~5.0.25",
      "@types/node": "^20.0.0",
      "svelte": "~4.2.20",
      "svelte-loader": "^3.2.4",
      "svelte-preprocess": "^6.0.3",
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": false,
      "requiresBuildStep": false,
      "devCommand": null,
      "buildCommand": null,
      "testCommand": null,
      "defaultPort": null,
      "executionKind": "unsupported",
      "autoInstall": false,
      "autoStart": false
    },
    "icon": "visionos",
    "iconKey": "visionos",
    "badge": "Native Only · visionOS",
    "tags": [
      "nativescript",
      "visionos",
      "svelte",
      "svelte-native",
      "spatial",
      "vr"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Native Apple visionOS Svelte project (Edit-Only in browser). Requires macOS, Xcode 15.2+, visionOS SDK, and NativeScript CLI 8.7+ (`ns run vision --no-hmr`).",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/nativescript-visionos-svelte/1.0.0/nativescript-visionos-svelte.zip",
      "manifestPath": "templates/nativescript-visionos-svelte/1.0.0/manifest.json",
      "sha256": "1179dec58569cc46480c8615ee79e91de66a2be7e3b3096b70816bcff904f9c8",
      "archiveSize": 45722,
      "uncompressedSize": 175820,
      "fileCount": 18,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "nativescript-visionos-ts",
    "aliases": [
      "ns-vision",
      "ns-visionos",
      "nativescript-visionos"
    ],
    "name": "NativeScript + visionOS (TypeScript)",
    "title": "NativeScript visionOS (TypeScript)",
    "description": "NativeScript 9 + @nativescript/visionos TypeScript starter with SwiftUI NativeScriptApp lifecycle, spatial window scenes, and glassmorphic layout.",
    "kind": "starter",
    "framework": "nativescript-visionos",
    "language": "TypeScript",
    "languageVariant": "visionOS + TypeScript",
    "variants": [
      "TypeScript",
      "Angular",
      "React",
      "SolidJS",
      "Svelte",
      "Vue"
    ],
    "variantGroup": "nativescript-visionos",
    "category": "plain",
    "categories": [
      "Mobile/VR"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "Apache-2.0 / MIT",
    "supportStatus": "native_only",
    "verificationStatus": "unsupported",
    "runtimeType": "native-toolchain",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/main-page.ts",
    "dependencies": {
      "@nativescript/core": "~9.1.0",
      "@nativescript/visionos": "~9.1.1"
    },
    "devDependencies": {
      "@nativescript/types": "~9.0.0",
      "@nativescript/webpack": "~5.0.25",
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": false,
      "requiresBuildStep": false,
      "devCommand": null,
      "buildCommand": null,
      "testCommand": null,
      "defaultPort": null,
      "executionKind": "unsupported",
      "autoInstall": false,
      "autoStart": false
    },
    "icon": "visionos",
    "iconKey": "visionos",
    "badge": "Native Only · visionOS",
    "tags": [
      "nativescript",
      "visionos",
      "vision-pro",
      "spatial",
      "swiftui",
      "vr",
      "typescript"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Native Apple visionOS project (Edit-Only in browser). Requires macOS, Xcode 15.2+, visionOS SDK, Vision Pro Simulator, and NativeScript CLI 8.7+ (`ns run vision --no-hmr`).",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/nativescript-visionos-ts/1.0.0/nativescript-visionos-ts.zip",
      "manifestPath": "templates/nativescript-visionos-ts/1.0.0/manifest.json",
      "sha256": "956551ac4f3668f53ac06876f35d1cb74576946d6231b54cb32f26f6ea5ddf13",
      "archiveSize": 44538,
      "uncompressedSize": 166674,
      "fileCount": 22,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "nativescript-visionos-vue",
    "aliases": [
      "ns-vision-vue"
    ],
    "name": "NativeScript + visionOS (Vue 3)",
    "title": "NativeScript visionOS (Vue 3)",
    "description": "NativeScript 9 + @nativescript/visionos + Vue 3 starter with SwiftUI window scenes, $navigateTo routing, and spatial UI styling.",
    "kind": "starter",
    "framework": "nativescript-visionos",
    "language": "TypeScript",
    "languageVariant": "visionOS + Vue 3",
    "variants": [
      "TypeScript",
      "Angular",
      "React",
      "SolidJS",
      "Svelte",
      "Vue"
    ],
    "variantGroup": "nativescript-visionos",
    "category": "plain",
    "categories": [
      "Mobile/VR"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "Apache-2.0 / MIT",
    "supportStatus": "native_only",
    "verificationStatus": "unsupported",
    "runtimeType": "native-toolchain",
    "projectType": "vue",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/components/Home.vue",
    "dependencies": {
      "@nativescript/core": "~9.1.0",
      "@nativescript/visionos": "~9.1.1",
      "nativescript-vue": "^3.1.2"
    },
    "devDependencies": {
      "@nativescript/types": "~9.0.0",
      "@nativescript/webpack": "~5.0.25",
      "@types/node": "^20.0.0",
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": false,
      "requiresBuildStep": false,
      "devCommand": null,
      "buildCommand": null,
      "testCommand": null,
      "defaultPort": null,
      "executionKind": "unsupported",
      "autoInstall": false,
      "autoStart": false
    },
    "icon": "visionos",
    "iconKey": "visionos",
    "badge": "Native Only · visionOS",
    "tags": [
      "nativescript",
      "visionos",
      "vue",
      "vue3",
      "spatial",
      "vision-pro",
      "vr"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Native Apple visionOS Vue 3 project (Edit-Only in browser). Requires macOS, Xcode 15.2+, visionOS SDK, and NativeScript CLI 8.7+ (`ns run vision --no-hmr`).",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/nativescript-visionos-vue/1.0.0/nativescript-visionos-vue.zip",
      "manifestPath": "templates/nativescript-visionos-vue/1.0.0/manifest.json",
      "sha256": "b104f3fc27c2c78dde130de6223d947c0bf7b00be9bf33a19e9b212ac975009c",
      "archiveSize": 44039,
      "uncompressedSize": 166523,
      "fileCount": 18,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "nativescript-vue",
    "aliases": [
      "ns-vue",
      "nativescript-vue3"
    ],
    "name": "NativeScript (Vue 3)",
    "title": "NativeScript Mobile (Vue 3)",
    "description": "NativeScript 9 + Vue 3 starter using nativescript-vue 3.1, <script setup>, $navigateTo routing, and reactive composable state.",
    "kind": "starter",
    "framework": "nativescript",
    "language": "TypeScript",
    "languageVariant": "NativeScript 9 + Vue 3",
    "variants": [
      "JavaScript",
      "TypeScript",
      "Angular",
      "Vue",
      "Svelte",
      "React"
    ],
    "variantGroup": "nativescript-mobile",
    "category": "plain",
    "categories": [
      "Mobile/VR"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "Apache-2.0 / MIT",
    "supportStatus": "native_only",
    "verificationStatus": "unsupported",
    "runtimeType": "native-toolchain",
    "projectType": "vue",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "src/components/Home.vue",
    "dependencies": {
      "@nativescript/core": "~9.1.0",
      "nativescript-vue": "^3.1.2"
    },
    "devDependencies": {
      "@nativescript/types": "~9.0.0",
      "@nativescript/webpack": "~5.0.31",
      "@types/node": "^20.0.0",
      "typescript": "^5.7.2"
    },
    "startupConfig": {
      "requiresInstall": false,
      "requiresBuildStep": false,
      "devCommand": null,
      "buildCommand": null,
      "testCommand": null,
      "defaultPort": null,
      "executionKind": "unsupported",
      "autoInstall": false,
      "autoStart": false
    },
    "icon": "nativescript",
    "iconKey": "nativescript",
    "badge": "Native Only · Vue 3",
    "tags": [
      "nativescript",
      "vue",
      "vue3",
      "mobile",
      "android",
      "ios"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Native mobile Vue 3 project (Edit-Only in browser). Requires local NativeScript CLI, Android SDK, or macOS + Xcode.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/nativescript-vue/1.0.0/nativescript-vue.zip",
      "manifestPath": "templates/nativescript-vue/1.0.0/manifest.json",
      "sha256": "2e01c26f5be20d8032f1e7abfc04d8f9d996555ef7db6203346cdf3948bfcb9c",
      "archiveSize": 43932,
      "uncompressedSize": 166184,
      "fileCount": 18,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "jq-wasm-starter",
    "aliases": [
      "jq-wasm",
      "jq-json"
    ],
    "name": "jq 1.8.2 (WASM)",
    "title": "jq JSON Processor (jq-wasm)",
    "description": "Authentic upstream jq 1.8.2 compiled to WebAssembly for structured JSON querying, filtering, aggregation, and genuine jq syntax error reporting.",
    "kind": "starter",
    "framework": "jq",
    "language": "jq",
    "languageVariant": "jq 1.8.2 (WASM)",
    "variants": [
      "jq"
    ],
    "variantGroup": "jq",
    "category": "Native Languages",
    "categories": [
      "Native Languages"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "ready",
    "verificationStatus": "verified",
    "runtimeType": "wasm-sandbox",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "filter.jq",
    "dependencies": {},
    "devDependencies": {},
    "startupConfig": {
      "requiresInstall": false,
      "autoInstall": false,
      "autoStart": true,
      "requiresBuildStep": false,
      "executionKind": "cli-only",
      "devCommand": null,
      "buildCommand": null
    },
    "icon": "jq",
    "iconKey": "jq",
    "badge": "jq 1.8.2 WASM",
    "tags": [
      "jq",
      "json",
      "wasm",
      "cli",
      "query",
      "native-languages"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Runs authentic upstream jq 1.8.2 in WebAssembly via jq-wasm inside an isolated Web Worker. Uses no JavaScript eval or expression substitution.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/jq-wasm-starter/1.0.0/jq-wasm-starter.zip",
      "manifestPath": "templates/jq-wasm-starter/1.0.0/manifest.json",
      "sha256": "1eaafd23bc1784f85128cbb626f545d8792fbe5e8d3c576f53cbe0da8322c537",
      "archiveSize": 2229,
      "uncompressedSize": 3285,
      "fileCount": 5,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "php-multi-file",
    "aliases": [
      "php-forms",
      "php-sqlite"
    ],
    "name": "PHP Multi-File + SQLite Forms",
    "title": "PHP 8.3 Multi-File App with Forms & SQLite",
    "description": "Multi-page PHP 8.3 application featuring HTML POST forms, redirects, shared layouts, and PDO SQLite storage in @php-wasm/web.",
    "kind": "starter",
    "framework": "php",
    "language": "PHP",
    "languageVariant": "PHP 8.3 Multi-File",
    "variants": [
      "PHP"
    ],
    "variantGroup": "php",
    "category": "Native Languages",
    "categories": [
      "Native Languages"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "ready",
    "verificationStatus": "verified",
    "runtimeType": "wasm-sandbox",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "index.php",
    "dependencies": {},
    "devDependencies": {},
    "startupConfig": {
      "requiresInstall": false,
      "autoInstall": false,
      "autoStart": true,
      "requiresBuildStep": false,
      "executionKind": "web-server",
      "devCommand": null,
      "buildCommand": null
    },
    "icon": "php",
    "iconKey": "php",
    "badge": "PHP + SQLite",
    "tags": [
      "php",
      "sqlite",
      "forms",
      "multi-page",
      "wasm",
      "native-languages"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Executes real PHP 8.3.37 + PDO SQLite in an isolated Web Worker. SQLite state persists within the active worker session until Reset Workspace is invoked.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/php-multi-file/1.0.0/php-multi-file.zip",
      "manifestPath": "templates/php-multi-file/1.0.0/manifest.json",
      "sha256": "6d6227548530497b8765eb9d11bf4c2496571a41fec055920fe897a3446599e9",
      "archiveSize": 5959,
      "uncompressedSize": 11765,
      "fileCount": 8,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "php-starter",
    "aliases": [
      "php-wasm",
      "php-basic"
    ],
    "name": "PHP 8.3 (WASM)",
    "title": "PHP 8.3 WebAssembly Starter",
    "description": "Genuine PHP 8.3 execution and live HTML preview powered by @php-wasm/web inside an isolated browser worker.",
    "kind": "starter",
    "framework": "php",
    "language": "PHP",
    "languageVariant": "PHP 8.3 (WASM)",
    "variants": [
      "PHP"
    ],
    "variantGroup": "php",
    "category": "Native Languages",
    "categories": [
      "Native Languages"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "ready",
    "verificationStatus": "verified",
    "runtimeType": "wasm-sandbox",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "index.php",
    "dependencies": {},
    "devDependencies": {},
    "startupConfig": {
      "requiresInstall": false,
      "autoInstall": false,
      "autoStart": true,
      "requiresBuildStep": false,
      "executionKind": "web-server",
      "devCommand": null,
      "buildCommand": null
    },
    "icon": "php",
    "iconKey": "php",
    "badge": "PHP 8.3 WASM",
    "tags": [
      "php",
      "php-wasm",
      "wasm",
      "server-side",
      "native-languages"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Executes real PHP 8.3.37 in an isolated Web Worker via @php-wasm/web. Composer remote installs, external DB sockets, and outbound HTTP requests are unsupported.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/php-starter/1.0.0/php-starter.zip",
      "manifestPath": "templates/php-starter/1.0.0/manifest.json",
      "sha256": "bdcaa6aaccae63ea653c7489362fe3fdb014d9a1e45af7331331236ad34917fd",
      "archiveSize": 3772,
      "uncompressedSize": 6128,
      "fileCount": 6,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "python-multi-file",
    "aliases": [
      "python-numpy",
      "python-packages"
    ],
    "name": "Python Multi-File + NumPy",
    "title": "Multi-File Python Project with NumPy (Pyodide)",
    "description": "Multi-package Python workspace using local modules and Pyodide prebuilt NumPy arrays inside a sandboxed Web Worker.",
    "kind": "starter",
    "framework": "python",
    "language": "Python",
    "languageVariant": "Python 3.12 Multi-File",
    "variants": [
      "Python"
    ],
    "variantGroup": "python",
    "category": "Native Languages",
    "categories": [
      "Native Languages"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "ready",
    "verificationStatus": "verified",
    "runtimeType": "wasm-sandbox",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "main.py",
    "dependencies": {},
    "devDependencies": {},
    "startupConfig": {
      "requiresInstall": false,
      "autoInstall": false,
      "autoStart": true,
      "requiresBuildStep": false,
      "executionKind": "cli-only",
      "devCommand": null,
      "buildCommand": null
    },
    "icon": "python",
    "iconKey": "python",
    "badge": "Pyodide + NumPy",
    "tags": [
      "python",
      "pyodide",
      "numpy",
      "multi-file",
      "native-languages"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Loads Pyodide v0.27.8 and verified Pyodide wheels such as numpy in an isolated Web Worker. Arbitrary PyPI binary wheels and system networking are blocked.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/python-multi-file/1.0.0/python-multi-file.zip",
      "manifestPath": "templates/python-multi-file/1.0.0/manifest.json",
      "sha256": "86722dd9a6d484e5effe64b7b76eb97a2f0d193994a24a25aab5c8008a07fa22",
      "archiveSize": 2908,
      "uncompressedSize": 3171,
      "fileCount": 9,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "python-starter",
    "aliases": [
      "python-wasm",
      "pyodide-starter"
    ],
    "name": "Python (Pyodide)",
    "title": "Python 3.12 Starter (Pyodide WASM)",
    "description": "Browser-executable Python 3.12 starter powered by Pyodide WebAssembly with stdout/stderr capture, tracebacks, and worker cancellation.",
    "kind": "starter",
    "framework": "python",
    "language": "Python",
    "languageVariant": "Python 3.12 (Pyodide)",
    "variants": [
      "Python"
    ],
    "variantGroup": "python",
    "category": "Native Languages",
    "categories": [
      "Native Languages"
    ],
    "difficulty": "beginner",
    "author": "GB Coder",
    "license": "MIT",
    "supportStatus": "ready",
    "verificationStatus": "verified",
    "runtimeType": "wasm-sandbox",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "main.py",
    "dependencies": {},
    "devDependencies": {},
    "startupConfig": {
      "requiresInstall": false,
      "autoInstall": false,
      "autoStart": true,
      "requiresBuildStep": false,
      "executionKind": "cli-only",
      "devCommand": null,
      "buildCommand": null
    },
    "icon": "python",
    "iconKey": "python",
    "badge": "Pyodide 3.12",
    "tags": [
      "python",
      "pyodide",
      "wasm",
      "cpython",
      "native-languages"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Executes CPython 3.12 in an isolated Web Worker via Pyodide WebAssembly. Raw sockets, subprocesses, multiprocessing, and native C extensions outside Pyodide wheels are unsupported.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/python-starter/1.0.0/python-starter.zip",
      "manifestPath": "templates/python-starter/1.0.0/manifest.json",
      "sha256": "cc07fe656de9ee23c7fa2d676935fa5164f68fc0d02cad422c9dfc7a409e03b7",
      "archiveSize": 2631,
      "uncompressedSize": 3505,
      "fileCount": 6,
      "trustVerifiedByPinnedManifest": true
    }
  },
  {
    "id": "wordpress-playground",
    "aliases": [
      "wp-playground",
      "wordpress-wasm"
    ],
    "name": "WordPress Playground",
    "title": "WordPress 6.7 Playground (SQLite + PHP WASM)",
    "description": "Official WordPress Playground WASM environment with SQLite database integration, custom theme, plugin shortcodes, REST route, and sandboxed wp-admin access.",
    "kind": "starter",
    "framework": "wordpress",
    "language": "PHP",
    "languageVariant": "WordPress 6.7 + SQLite",
    "variants": [
      "PHP"
    ],
    "variantGroup": "wordpress",
    "category": "Native Languages",
    "categories": [
      "Native Languages"
    ],
    "difficulty": "intermediate",
    "author": "GB Coder",
    "license": "GPL-2.0-or-later",
    "supportStatus": "experimental",
    "verificationStatus": "experimental",
    "runtimeType": "wasm-sandbox",
    "projectType": "plain",
    "recommendedEditor": "vscode",
    "packageManager": "npm",
    "entry": "wp-content/plugins/gb-starter-plugin/gb-starter-plugin.php",
    "dependencies": {},
    "devDependencies": {},
    "startupConfig": {
      "requiresInstall": false,
      "autoInstall": false,
      "autoStart": true,
      "requiresBuildStep": false,
      "executionKind": "web-server",
      "devCommand": null,
      "buildCommand": null
    },
    "icon": "wordpress",
    "iconKey": "wordpress",
    "badge": "WP Playground (Exp)",
    "tags": [
      "wordpress",
      "playground",
      "php-wasm",
      "sqlite",
      "cms",
      "native-languages"
    ],
    "isOfficial": true,
    "requiresBuildStep": false,
    "runtimeNotes": "Downloads official WordPress 6.7 + SQLite Playground bundles inside an isolated Web Worker on demand. Runs ephemeral sandbox wp-admin (admin/password) without outbound WP.org directory installs or host app credential access.",
    "source": "remote",
    "remoteMetadata": {
      "version": "1.0.0",
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
      "archivePath": "templates/wordpress-playground/1.0.0/wordpress-playground.zip",
      "manifestPath": "templates/wordpress-playground/1.0.0/manifest.json",
      "sha256": "402c8e025302fdf5fab2eb3f002002f836cbfa7b4a46d7afbeb694346864e0fa",
      "archiveSize": 3880,
      "uncompressedSize": 5417,
      "fileCount": 7,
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
    "license": "MIT",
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
      "commitSha": "35554492d2a232be522a11040412a88628686f2b",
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
