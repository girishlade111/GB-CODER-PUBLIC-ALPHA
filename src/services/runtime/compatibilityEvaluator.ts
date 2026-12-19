import { EXECUTION_MODE } from './executionPolicy';
import type { RuntimeDescriptor } from './contracts';
import type { GraphRunTargetNode } from './projectGraphBuilder';

/**
 * Hard Compatibility Evaluator (MR-03).
 *
 * Applies strict compatibility, browser-API, licensing, capability, ABI, and
 * SQL-dialect filters BEFORE ranking. Pure and passive: never boots engines,
 * downloads assets, or accesses the network.
 */

export interface BrowserEnvironmentSnapshot {
  secureContext: boolean;
  crossOriginIsolated: boolean;
  sharedArrayBuffer: boolean;
  webAssembly: boolean;
  webWorkers: boolean;
  opfsAvailable?: boolean;
}

export function detectCurrentBrowserEnvironment(): BrowserEnvironmentSnapshot {
  const g = typeof globalThis !== 'undefined' ? (globalThis as Record<string, unknown>) : {};
  return {
    secureContext: Boolean(g.isSecureContext),
    crossOriginIsolated: Boolean(g.crossOriginIsolated),
    sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
    webAssembly: typeof WebAssembly !== 'undefined',
    webWorkers: typeof Worker !== 'undefined',
    opfsAvailable:
      typeof navigator !== 'undefined' &&
      Boolean(navigator.storage && typeof navigator.storage.getDirectory === 'function'),
  };
}

export type CompatibilityLevel =
  | 'verified'
  | 'experimental'
  | 'informational'
  | 'incompatible';

export type RejectionCode =
  | 'REMOTE_EXECUTION_BLOCKED'
  | 'ENGINE_UNSUPPORTED'
  | 'LICENSE_RESTRICTED'
  | 'LICENSE_REVIEW_REQUIRED'
  | 'CONTAINER_REQUIRED'
  | 'LANGUAGE_MISMATCH'
  | 'DIALECT_MISMATCH'
  | 'FRAMEWORK_MISMATCH'
  | 'MISSING_DEV_SERVER'
  | 'MISSING_COMPILER'
  | 'MISSING_DATABASE'
  | 'INSECURE_CONTEXT'
  | 'COOP_COEP_MISSING'
  | 'SAB_UNAVAILABLE'
  | 'WASM_UNAVAILABLE'
  | 'WORKERS_UNAVAILABLE';

export interface CompatibilityRejection {
  code: RejectionCode;
  message: string;
}

export interface CompatibilityEvaluation {
  engineId: string;
  descriptorVersion: string;
  compatible: boolean;
  runnable: boolean;
  hasAdapter: boolean;
  compatibilityLevel: CompatibilityLevel;
  matchedLanguages: string[];
  matchedFrameworks: string[];
  matchedDialects: string[];
  rejectionReasons: CompatibilityRejection[];
  warnings: string[];
  evidence: string[];
  limitations: string[];
  requiresConfirmation: boolean;
  licenseStatus: RuntimeDescriptor['license']['commercialUseStatus'];
}

export interface CompatibilityContext {
  environment?: BrowserEnvironmentSnapshot;
  hasAdapter: boolean;
  requireApprovedLicense?: boolean;
}

const SQL_DIALECTS = new Set(['postgresql', 'sqlite', 'duckdb', 'mysql']);

export class CompatibilityEvaluator {
  public static evaluate(
    target: GraphRunTargetNode,
    descriptor: RuntimeDescriptor,
    context: CompatibilityContext,
  ): CompatibilityEvaluation {
    const env = context.environment ?? detectCurrentBrowserEnvironment();
    const rejections: CompatibilityRejection[] = [];
    const warnings: string[] = [];
    const evidence: string[] = [...descriptor.evidence.evidenceRefs];
    const req = target.requiredCapabilities;
    const caps = descriptor.capabilities;

    // 1. Permanent browser-only policy
    if (descriptor.executionMode !== EXECUTION_MODE) {
      rejections.push({
        code: 'REMOTE_EXECUTION_BLOCKED',
        message: `Engine "${descriptor.id}" is not browser-only.`,
      });
    }

    // 2. Explicitly unsupported engines
    if (descriptor.supportLevel === 'unsupported') {
      rejections.push({
        code: 'ENGINE_UNSUPPORTED',
        message: `Engine "${descriptor.id}" is marked unsupported.`,
      });
    }

    // 3. Licensing gate
    const { commercialUseStatus, redistributionStatus, spdx } = descriptor.license;
    if (commercialUseStatus === 'restricted' || redistributionStatus === 'restricted') {
      rejections.push({
        code: 'LICENSE_RESTRICTED',
        message: `License "${spdx}" restricts commercial use or redistribution.`,
      });
    } else if (
      commercialUseStatus === 'review-required' ||
      redistributionStatus === 'review-required'
    ) {
      if (context.requireApprovedLicense) {
        rejections.push({
          code: 'LICENSE_REVIEW_REQUIRED',
          message: `License "${spdx}" requires review before enabling "${descriptor.id}".`,
        });
      } else {
        warnings.push(`License "${spdx}" is marked review-required.`);
      }
    }

    // 4. Container-only constraint
    if (target.constraints.some((c) => c.code === 'CONTAINER_RUNTIME_UNSUPPORTED')) {
      rejections.push({
        code: 'CONTAINER_REQUIRED',
        message: 'Target includes Dockerfile/docker-compose requiring a container runtime unavailable in browser-only mode.',
      });
    }

    // 5. Language, SQL dialect, and framework matching
    const engineLangs = caps.language.languages.map((l) => l.toLowerCase());
    const targetLangs = req.languages.map((l) => l.toLowerCase());
    const targetDialects = targetLangs.filter((l) => SQL_DIALECTS.has(l));
    const matchedLanguages = targetLangs.filter((l) => engineLangs.includes(l));
    const matchedDialects = targetDialects.filter((d) => engineLangs.includes(d));
    const engineFrameworks = caps.framework.frameworks.map((f) => f.toLowerCase());
    const matchedFrameworks = req.frameworks.filter((f) =>
      engineFrameworks.includes(f.toLowerCase()),
    );

    if (req.requiresDatabase && targetDialects.length > 0 && matchedDialects.length === 0) {
      rejections.push({
        code: 'DIALECT_MISMATCH',
        message: `Requires SQL dialect [${targetDialects.join(', ')}], not declared by "${descriptor.id}".`,
      });
    } else if (
      targetLangs.length > 0 &&
      matchedLanguages.length === 0 &&
      !(req.requiresDatabase && caps.database.sql)
    ) {
      rejections.push({
        code: 'LANGUAGE_MISMATCH',
        message: `Target requires language(s) [${targetLangs.join(', ')}]; "${descriptor.id}" supports [${engineLangs.join(', ')}].`,
      });
    }

    if (
      req.frameworks.includes('wordpress') &&
      !engineFrameworks.includes('wordpress')
    ) {
      rejections.push({
        code: 'FRAMEWORK_MISMATCH',
        message: `Target requires WordPress runtime; "${descriptor.id}" does not declare WordPress framework support.`,
      });
    }

    // 6. Hard capability requirements
    if (req.requiresDevServer && !caps.framework.devServer) {
      rejections.push({
        code: 'MISSING_DEV_SERVER',
        message: `Target "${target.name}" requires a local dev server, unsupported by "${descriptor.id}".`,
      });
    }
    if (req.requiresCompilation && !caps.compiler.compilation) {
      rejections.push({
        code: 'MISSING_COMPILER',
        message: `Target "${target.name}" requires compilation/build support, unsupported by "${descriptor.id}".`,
      });
    }
    if (req.requiresDatabase && !caps.database.sql) {
      rejections.push({
        code: 'MISSING_DATABASE',
        message: `Target "${target.name}" requires SQL database support, unsupported by "${descriptor.id}".`,
      });
    }
    if (req.requiresHtmlPreview && !caps.framework.htmlPreview) {
      warnings.push(`Engine "${descriptor.id}" does not advertise HTML preview support.`);
    }

    // 7. Browser API and isolation requirements
    const breq = descriptor.browserRequirements;
    if (breq.secureContext && !env.secureContext) {
      rejections.push({
        code: 'INSECURE_CONTEXT',
        message: `Engine "${descriptor.id}" requires a secure HTTPS context.`,
      });
    }
    if (breq.crossOriginIsolated && !env.crossOriginIsolated) {
      rejections.push({
        code: 'COOP_COEP_MISSING',
        message: `Engine "${descriptor.id}" requires cross-origin isolation (COOP/COEP headers).`,
      });
    }
    if (breq.sharedArrayBuffer && !env.sharedArrayBuffer) {
      rejections.push({
        code: 'SAB_UNAVAILABLE',
        message: `Engine "${descriptor.id}" requires SharedArrayBuffer.`,
      });
    }
    if (breq.webAssembly && !env.webAssembly) {
      rejections.push({
        code: 'WASM_UNAVAILABLE',
        message: `Engine "${descriptor.id}" requires WebAssembly support.`,
      });
    }
    if (breq.webWorkers && !env.webWorkers) {
      rejections.push({
        code: 'WORKERS_UNAVAILABLE',
        message: `Engine "${descriptor.id}" requires Web Workers for isolation.`,
      });
    }

    // 8. Native dependency warning disclosure (never falsely certified verified)
    const hasNativeDepWarning = target.constraints.some(
      (c) => c.code === 'NATIVE_DEPENDENCY_WARNING',
    );
    if (hasNativeDepWarning) {
      warnings.push(
        'Target declares native/binary dependencies that may not run inside browser WebAssembly.',
      );
    }

    if (descriptor.evidence.verificationMethod === 'source-inspection') {
      evidence.push('verification:source-inspection-only');
    }

    const compatible = rejections.length === 0;
    const isPlanned = descriptor.supportLevel === 'planned' || !context.hasAdapter;
    const runnable = compatible && !isPlanned;

    let compatibilityLevel: CompatibilityLevel;
    if (!compatible) {
      compatibilityLevel = 'incompatible';
    } else if (isPlanned) {
      compatibilityLevel = 'informational';
    } else if (
      descriptor.supportLevel === 'experimental' ||
      hasNativeDepWarning ||
      descriptor.evidence.verificationMethod !== 'browser-e2e'
    ) {
      compatibilityLevel = 'experimental';
    } else {
      compatibilityLevel = 'verified';
    }

    const requiresConfirmation =
      runnable &&
      (compatibilityLevel === 'experimental' ||
        commercialUseStatus === 'review-required' ||
        hasNativeDepWarning);

    return {
      engineId: descriptor.id,
      descriptorVersion: descriptor.version,
      compatible,
      runnable,
      hasAdapter: context.hasAdapter,
      compatibilityLevel,
      matchedLanguages,
      matchedFrameworks,
      matchedDialects,
      rejectionReasons: rejections,
      warnings,
      evidence: Array.from(new Set(evidence)),
      limitations: [...descriptor.limitations],
      requiresConfirmation,
      licenseStatus: commercialUseStatus,
    };
  }
}
