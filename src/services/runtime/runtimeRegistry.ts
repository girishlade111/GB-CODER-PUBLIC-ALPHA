import {
  EXECUTION_MODE,
  authorizeExecution,
  validateRuntimeRegistrationMetadata,
  type ExecutionAuthorizationRequest,
  type ExecutionAuthorizationResult,
} from './executionPolicy';
import {
  REGISTRY_SCHEMA_VERSION,
  RuntimeError,
  createEngineNotImplementedError,
  type LazyRuntimeAdapterFactory,
  type RuntimeAdapter,
  type RuntimeCapabilities,
  type RuntimeCategory,
  type RuntimeDescriptor,
  type RuntimeSupportLevel,
} from './contracts';

const VALID_CATEGORIES = new Set<RuntimeCategory>([
  'container',
  'wasm-vm',
  'language-runtime',
  'database',
  'data-tool',
]);

const VALID_SUPPORT_LEVELS = new Set<RuntimeSupportLevel>([
  'verified-full',
  'verified-partial',
  'experimental',
  'planned',
  'unsupported',
]);

export interface LicenseGateResult {
  allowed: boolean;
  commercialUseStatus: RuntimeDescriptor['license']['commercialUseStatus'];
  redistributionStatus: RuntimeDescriptor['license']['redistributionStatus'];
  requiresReview: boolean;
  reason?: string;
}

export interface LoadAdapterOptions {
  /**
   * When true, blocks loading runtimes whose commercial-use license status is
   * `review-required`. `restricted` is always blocked regardless of this flag.
   */
  requireApprovedLicense?: boolean;
}

interface RegistryEntry {
  descriptor: RuntimeDescriptor;
  factory?: LazyRuntimeAdapterFactory;
}

function cloneDescriptor(descriptor: RuntimeDescriptor): RuntimeDescriptor {
  return {
    ...descriptor,
    capabilities: {
      engine: { ...descriptor.capabilities.engine },
      language: {
        ...descriptor.capabilities.language,
        languages: [...descriptor.capabilities.language.languages],
      },
      framework: {
        ...descriptor.capabilities.framework,
        frameworks: [...descriptor.capabilities.framework.frameworks],
      },
      compiler: { ...descriptor.capabilities.compiler },
      database: { ...descriptor.capabilities.database },
      tooling: {
        ...descriptor.capabilities.tooling,
        packageManagers: [...descriptor.capabilities.tooling.packageManagers],
      },
    },
    browserRequirements: {
      ...descriptor.browserRequirements,
      ...(descriptor.browserRequirements.minBrowsers
        ? { minBrowsers: [...descriptor.browserRequirements.minBrowsers] }
        : {}),
    },
    resourceCost: { ...descriptor.resourceCost },
    assetIntegrity: {
      ...descriptor.assetIntegrity,
      ...(descriptor.assetIntegrity.pinnedAssets
        ? { pinnedAssets: [...descriptor.assetIntegrity.pinnedAssets] }
        : {}),
    },
    license: { ...descriptor.license },
    evidence: {
      ...descriptor.evidence,
      testedVersions: [...descriptor.evidence.testedVersions],
      testedBrowsers: [...descriptor.evidence.testedBrowsers],
      evidenceRefs: [...descriptor.evidence.evidenceRefs],
      ...(descriptor.evidence.historicalEvidence
        ? { historicalEvidence: descriptor.evidence.historicalEvidence.map((h) => ({ ...h })) }
        : {}),
    },
    constraints: descriptor.constraints.map((c) => ({ ...c })),
    limitations: [...descriptor.limitations],
  };
}

/**
 * Validates a runtime descriptor against MR-00 licensing policy and MR-01
 * schema/evidence invariants without importing or running the runtime engine.
 */
export function validateRuntimeDescriptor(descriptor: RuntimeDescriptor): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (!descriptor || typeof descriptor !== 'object') {
    return { valid: false, errors: ['Descriptor must be an object.'] };
  }
  if (!descriptor.id || !/^[a-z0-9][a-z0-9-]*$/.test(descriptor.id)) {
    errors.push('id must be non-empty lowercase kebab-case.');
  }
  if (!descriptor.name?.trim()) {
    errors.push('name is required.');
  }
  if (!VALID_CATEGORIES.has(descriptor.category)) {
    errors.push(`Invalid category: "${String(descriptor.category)}".`);
  }
  if (!descriptor.version?.trim()) {
    errors.push('version is required.');
  }
  if (descriptor.executionMode !== EXECUTION_MODE) {
    errors.push(`executionMode must be "${EXECUTION_MODE}".`);
  }
  if (!VALID_SUPPORT_LEVELS.has(descriptor.supportLevel)) {
    errors.push(`Invalid supportLevel: "${String(descriptor.supportLevel)}".`);
  }
  if (!descriptor.license?.reviewDate?.trim()) {
    errors.push('license.reviewDate is required.');
  }

  // Reuse MR-00 licensing/provenance validator.
  // Planned/unsupported engines do not yet have tested browser evidence, so pass
  // declared browserRequirement target metadata until promotion.
  const isUnintegrated =
    descriptor.supportLevel === 'planned' || descriptor.supportLevel === 'unsupported';
  const browserCompatibility = descriptor.browserRequirements?.minBrowsers?.length
    ? descriptor.browserRequirements.minBrowsers
    : descriptor.evidence?.testedBrowsers?.length
      ? descriptor.evidence.testedBrowsers
      : isUnintegrated
        ? ['unverified-planned']
        : [];
  const metaCheck = validateRuntimeRegistrationMetadata({
    runtimeId: descriptor.id,
    upstreamSource: descriptor.license?.upstreamSource,
    pinnedVersion: descriptor.version,
    licenseSpdx: descriptor.license?.spdx,
    commercialUseStatus: descriptor.license?.commercialUseStatus,
    redistributionStatus: descriptor.license?.redistributionStatus,
    browserCompatibility,
    limitations: descriptor.limitations,
    integrityRequirement: descriptor.assetIntegrity?.pinningStrategy,
  });
  if (!metaCheck.valid) {
    for (const field of metaCheck.missing) {
      errors.push(`Missing required licensing/provenance field: ${field}.`);
    }
  }

  // Never permit classifying untested or source-inspected-only engines as verified.
  if (descriptor.supportLevel === 'verified-full') {
    if (descriptor.evidence.verificationMethod !== 'browser-e2e') {
      errors.push('verified-full requires evidence.verificationMethod === "browser-e2e".');
    }
    if (descriptor.evidence.testedVersions.length === 0) {
      errors.push('verified-full requires non-empty evidence.testedVersions.');
    }
    if (descriptor.evidence.testedBrowsers.length === 0) {
      errors.push('verified-full requires non-empty evidence.testedBrowsers.');
    }
    if (descriptor.evidence.evidenceRefs.length === 0) {
      errors.push('verified-full requires non-empty evidence.evidenceRefs.');
    }
  }

  if (descriptor.supportLevel === 'verified-partial') {
    if (descriptor.evidence.verificationMethod !== 'browser-e2e') {
      errors.push(
        'verified-partial requires browser-e2e verification; source-inspection or unit-test alone cannot certify real browser execution.',
      );
    }
    if (descriptor.evidence.testedVersions.length === 0) {
      errors.push('verified-partial requires non-empty evidence.testedVersions.');
    }
    if (descriptor.evidence.testedBrowsers.length === 0) {
      errors.push('verified-partial requires non-empty evidence.testedBrowsers.');
    }
    if (descriptor.evidence.evidenceRefs.length === 0) {
      errors.push('verified-partial requires non-empty evidence.evidenceRefs.');
    }
  }

  if (descriptor.assetIntegrity?.hashesVerified && !descriptor.assetIntegrity.hashAlgorithm) {
    errors.push('assetIntegrity.hashAlgorithm is required when hashesVerified is true.');
  }

  return { valid: errors.length === 0, errors };
}

export class UniversalRuntimeRegistry {
  public readonly schemaVersion = REGISTRY_SCHEMA_VERSION;
  private readonly entries = new Map<string, RegistryEntry>();

  /**
   * Registers a runtime descriptor and optional lazy adapter factory.
   * Never invokes the factory during registration.
   */
  public register(
    descriptor: RuntimeDescriptor,
    factory?: LazyRuntimeAdapterFactory,
  ): void {
    const validation = validateRuntimeDescriptor(descriptor);
    if (!validation.valid) {
      throw new RuntimeError(
        `Invalid runtime descriptor "${descriptor?.id ?? 'unknown'}": ${validation.errors.join(' ')}`,
        {
          code: 'INVALID_DESCRIPTOR',
          runtimeId: descriptor?.id,
          operation: 'register',
          recoverable: false,
        },
      );
    }

    if (this.entries.has(descriptor.id)) {
      throw new RuntimeError(
        `Duplicate runtime ID "${descriptor.id}". Each runtime descriptor ID must be unique.`,
        {
          code: 'DUPLICATE_RUNTIME_ID',
          runtimeId: descriptor.id,
          operation: 'register',
          recoverable: false,
        },
      );
    }

    if (descriptor.supportLevel === 'planned' && factory) {
      throw new RuntimeError(
        `Planned runtime "${descriptor.id}" cannot register an executable adapter factory until promoted.`,
        {
          code: 'INVALID_DESCRIPTOR',
          runtimeId: descriptor.id,
          operation: 'register',
          recoverable: false,
        },
      );
    }

    this.entries.set(descriptor.id, {
      descriptor: cloneDescriptor(descriptor),
      factory,
    });
  }

  public get(id: string): RuntimeDescriptor | undefined {
    const entry = this.entries.get(id);
    return entry ? cloneDescriptor(entry.descriptor) : undefined;
  }

  public getByVersion(id: string, version: string): RuntimeDescriptor | undefined {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    const desc = entry.descriptor;
    const normalized = version.trim();
    if (!normalized) return undefined;
    if (desc.version === normalized || desc.evidence.testedVersions.includes(normalized)) {
      return cloneDescriptor(desc);
    }
    return undefined;
  }

  public getAll(): RuntimeDescriptor[] {
    return Array.from(this.entries.values(), (entry) => cloneDescriptor(entry.descriptor));
  }

  public getByCategory(category: RuntimeCategory): RuntimeDescriptor[] {
    return this.getAll().filter((d) => d.category === category);
  }

  public getByLanguage(language: string): RuntimeDescriptor[] {
    const target = language.trim().toLowerCase();
    if (!target) return [];
    return this.getAll().filter((d) =>
      d.capabilities.language.languages.some((lang) => lang.toLowerCase() === target),
    );
  }

  public getByFramework(framework: string): RuntimeDescriptor[] {
    const target = framework.trim().toLowerCase();
    if (!target) return [];
    return this.getAll().filter((d) =>
      d.capabilities.framework.frameworks.some((fw) => fw.toLowerCase() === target),
    );
  }

  public getBySupportLevel(level: RuntimeSupportLevel): RuntimeDescriptor[] {
    return this.getAll().filter((d) => d.supportLevel === level);
  }

  public queryCapabilities(
    predicate: (capabilities: RuntimeCapabilities, descriptor: RuntimeDescriptor) => boolean,
  ): RuntimeDescriptor[] {
    return this.getAll().filter((desc) => predicate(desc.capabilities, desc));
  }

  public hasAdapter(id: string): boolean {
    return Boolean(this.entries.get(id)?.factory);
  }

  public size(): number {
    return this.entries.size;
  }

  /**
   * Evaluates licensing gate for a registered runtime without loading its engine.
   */
  public checkLicenseGate(id: string): LicenseGateResult {
    const entry = this.entries.get(id);
    if (!entry) {
      return {
        allowed: false,
        commercialUseStatus: 'restricted',
        redistributionStatus: 'restricted',
        requiresReview: true,
        reason: `Runtime "${id}" is not registered.`,
      };
    }

    const { commercialUseStatus, redistributionStatus, spdx } = entry.descriptor.license;
    if (commercialUseStatus === 'restricted' || redistributionStatus === 'restricted') {
      return {
        allowed: false,
        commercialUseStatus,
        redistributionStatus,
        requiresReview: true,
        reason: `Runtime "${id}" (${spdx}) is restricted for commercial use or redistribution.`,
      };
    }

    if (commercialUseStatus === 'review-required' || redistributionStatus === 'review-required') {
      return {
        allowed: true,
        commercialUseStatus,
        redistributionStatus,
        requiresReview: true,
        reason: `Runtime "${id}" (${spdx}) requires commercial-use/redistribution license review.`,
      };
    }

    return {
      allowed: true,
      commercialUseStatus,
      redistributionStatus,
      requiresReview: false,
    };
  }

  /**
   * Unified authorization check combining MR-00 executionPolicy,
   * runtimeTrustRegistry, browser-only policy, and license gate.
   */
  public authorizeRuntimeExecution(
    id: string,
    request: Omit<ExecutionAuthorizationRequest, 'requestedRuntime'>,
    options?: LoadAdapterOptions,
  ): ExecutionAuthorizationResult {
    const entry = this.entries.get(id);
    if (!entry) {
      return {
        allowed: false,
        executionMode: EXECUTION_MODE,
        errorCode: 'UNSUPPORTED_RUNTIME',
        reason: `Runtime "${id}" is not registered.`,
      };
    }

    const licenseGate = this.checkLicenseGate(id);
    if (!licenseGate.allowed || (options?.requireApprovedLicense && licenseGate.requiresReview)) {
      return {
        allowed: false,
        executionMode: EXECUTION_MODE,
        errorCode: 'EXECUTION_DENIED_UNTRUSTED',
        reason: licenseGate.reason || `License gate blocked runtime "${id}".`,
      };
    }

    if (request.intent === 'auto-detect') {
      return authorizeExecution({ ...request, requestedRuntime: id });
    }

    if (!entry.factory) {
      const err = createEngineNotImplementedError(id, entry.descriptor.supportLevel);
      return {
        allowed: false,
        executionMode: EXECUTION_MODE,
        errorCode: 'UNSUPPORTED_RUNTIME',
        reason: err.message,
      };
    }

    return authorizeExecution({
      ...request,
      requestedRuntime: id,
    });
  }

  /**
   * Lazily instantiates the runtime adapter factory.
   * Never downloads or imports engines during registry inspection.
   */
  public async loadAdapter(
    id: string,
    options?: LoadAdapterOptions,
  ): Promise<RuntimeAdapter> {
    const entry = this.entries.get(id);
    if (!entry) {
      throw new RuntimeError(`Runtime "${id}" is not registered.`, {
        code: 'UNSUPPORTED_RUNTIME',
        runtimeId: id,
        operation: 'loadAdapter',
        recoverable: false,
      });
    }

    const licenseGate = this.checkLicenseGate(id);
    if (!licenseGate.allowed || (options?.requireApprovedLicense && licenseGate.requiresReview)) {
      throw new RuntimeError(
        licenseGate.reason || `License gate blocked loading runtime "${id}".`,
        {
          code: 'LICENSE_REVIEW_REQUIRED',
          runtimeId: id,
          operation: 'loadAdapter',
          recoverable: false,
          userAction: 'Complete commercial-use license review before enabling this runtime.',
        },
      );
    }

    if (!entry.factory) {
      throw createEngineNotImplementedError(id, entry.descriptor.supportLevel);
    }

    return entry.factory();
  }
}
