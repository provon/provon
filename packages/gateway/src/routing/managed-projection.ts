import type { ManagedProviderProject } from './managed-project.js';
import { createManagedProviderProject } from './managed-project.js';
import { defaultGatewayProviderRegistry } from '../providers/registry.js';
import type {
  GatewayProviderKeyModelBindingRuntimeProjection,
  GatewayProviderKeyRuntimeTargetProjection,
} from '../providers/keys.js';
import type { GatewayProviderSecret } from '../settings/schema.js';
import type { GatewayProjectRuntimeSnapshot } from './types.js';

/**
 * Raised when an approved operator target cannot be materialized into a valid
 * managed provider project. The deployment maps this to a fail-closed 503; it
 * must never silently fall back to an unapproved env target.
 */
export class ManagedProviderProjectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ManagedProviderProjectionError';
  }
}

/**
 * One public alias paired with the vendor model served for it, plus the
 * conservative token caps the wallet hold and request admission consume.
 * Protocol features and endpoint families stay with the execution template.
 */
export interface ManagedModelRouting {
  /** Public alias accepted by callers, e.g. `provon/deepseek-flash`. */
  publicModel: string;
  /** Vendor model id placed on the upstream wire. */
  upstreamModel: string;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
}

/**
 * Neutral execution-list row supplied by a private composition root. It carries
 * only catalog/routing decisions and token caps; technical execution metadata
 * (auth scheme, resilience policies, credential references, endpoint templates)
 * remains in the deployment env template the row is paired against.
 */
export interface ManagedProviderTargetInput {
  id: string;
  provider: string;
  driverId: string;
  /** Public alias accepted by callers, e.g. `provon/deepseek-flash`. */
  publicModels: readonly string[];
  /** Parallel vendor model ids for {@link publicModels}. */
  upstreamModels: readonly string[];
  /** Explicit operator endpoint; `null` means inherit the env template endpoint. */
  baseUrl: string | null;
  /**
   * Structured pairings with optional caps. When supplied it is the
   * authoritative pairing source; callers must not also send divergent parallel
   * arrays. When omitted, the positional arrays are used without operator caps.
   */
  routings?: readonly ManagedModelRouting[];
}

export interface ManagedProviderProjectionInput {
  /**
   * Validated env technical template. It supplies driver capabilities, caps,
   * endpoint templates and secret references; it never decides which targets
   * are approved.
   */
  template: ManagedProviderProject;
  /** Approved enabled targets only; disabled/unapproved rows are omitted upstream. */
  targets: readonly ManagedProviderTargetInput[];
  /** Deployment secrets keyed by the template secret reference. */
  credentials: Record<string, GatewayProviderSecret>;
  now?: () => number;
}

interface NormalizedRouting {
  publicModel: string;
  upstreamModel: string;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
}

function normalizeRoutings(target: ManagedProviderTargetInput): NormalizedRouting[] {
  if (target.routings && target.routings.length > 0) {
    if (target.publicModels.length > 0 || target.upstreamModels.length > 0) {
      throw new ManagedProviderProjectionError(
        `operator target ${target.id} must use either routings or parallel model arrays, not both`,
      );
    }
    return target.routings.map((routing) => ({ ...routing }));
  }
  return target.publicModels.map((publicModel, index) => ({
    publicModel,
    upstreamModel: target.upstreamModels[index]!,
  }));
}

/**
 * Projects the authoritative operator target list onto the shared managed
 * project contract. The result intentionally excludes template rows that are
 * absent from the approved list, so an old env target cannot receive traffic
 * after an admin disables or deletes it.
 */
export function createManagedProviderProjection(
  input: ManagedProviderProjectionInput,
): ManagedProviderProject | null {
  const now = input.now ?? Date.now;
  const approved = input.targets.filter(
    (target) => target.publicModels.length > 0 || (target.routings?.length ?? 0) > 0,
  );
  if (!approved.length) return null;

  const policyPatterns = new Map<string, { provider: string; targetId: string }>();
  const snapshotTargets: GatewayProviderKeyRuntimeTargetProjection[] = [];

  for (const target of approved) {
    const routings = normalizeRoutings(target);
    validateTargetShape(target, routings);
    const manifest = defaultGatewayProviderRegistry.manifest(target.driverId);
    if (!manifest) {
      throw new ManagedProviderProjectionError(
        `Unknown driver ${target.driverId} for operator target ${target.id}`,
      );
    }
    const templateTarget = input.template.snapshot.targets.find(
      (candidate) =>
        candidate.provider === target.provider && candidate.driverId === target.driverId,
    );
    if (!templateTarget) {
      throw new ManagedProviderProjectionError(
        `Operator target ${target.id} has no vendor execution template for ${target.provider}/${target.driverId}`,
      );
    }
    const templateCredential = templateTarget.credentials.find((credential) => credential.enabled);
    const authScheme = templateTarget.authScheme ?? manifest.authScheme;
    if (authScheme.kind !== 'none') {
      if (!templateCredential) {
        throw new ManagedProviderProjectionError(
          `Operator target ${target.id} has no enabled template credential reference`,
        );
      }
      if (!input.credentials[templateCredential.secret]) {
        throw new ManagedProviderProjectionError(
          `Operator target ${target.id} secret reference ${templateCredential.secret} is not provisioned`,
        );
      }
    }

    const modelBindings: GatewayProviderKeyModelBindingRuntimeProjection[] = [];
    for (let index = 0; index < routings.length; index += 1) {
      const routing = routings[index]!;
      const publicModel = routing.publicModel;
      const upstreamModel = routing.upstreamModel;
      validateModelPair(publicModel, upstreamModel, target.id);
      const templateBinding =
        templateTarget.modelBindings.find(
          (binding) => binding.enabled && binding.upstreamModelId === upstreamModel,
        ) ??
        templateTarget.modelBindings.find(
          (binding) => binding.enabled && binding.gatewayModelId === publicModel,
        ) ??
        null;
      const contextWindow = routing.contextWindow ?? templateBinding?.contextWindow;
      const maxOutputTokens = routing.maxOutputTokens ?? templateBinding?.maxOutputTokens;
      if (
        !Number.isSafeInteger(contextWindow) ||
        (contextWindow ?? 0) <= 0 ||
        !Number.isSafeInteger(maxOutputTokens) ||
        (maxOutputTokens ?? 0) <= 0 ||
        (maxOutputTokens ?? 0) > (contextWindow ?? 0)
      ) {
        throw new ManagedProviderProjectionError(
          `Operator target ${target.id} lacks valid capacity caps for ${publicModel}`,
        );
      }
      modelBindings.push({
        id: `${target.id}:binding:${index}`,
        gatewayModelId: publicModel,
        normalizedGatewayModelId: publicModel.toLowerCase(),
        upstreamModelId: upstreamModel,
        normalizedUpstreamModelId: upstreamModel.toLowerCase(),
        endpointTypes: templateBinding?.endpointTypes ?? ['chat-completions'],
        features: templateBinding?.features ?? [],
        enabled: true,
        source: 'manual',
        contextWindow,
        maxOutputTokens,
      });
      if (!policyPatterns.has(publicModel)) {
        policyPatterns.set(publicModel, { provider: target.provider, targetId: target.id });
      }
    }

    snapshotTargets.push({
      id: target.id,
      provider: target.provider,
      driverId: target.driverId,
      providerKind: 'preset',
      displayName: templateTarget.displayName,
      enabled: true,
      authType: 'byok',
      baseUrl: target.baseUrl ?? templateTarget.baseUrl,
      endpointConfig: target.baseUrl ? null : templateTarget.endpointConfig,
      authScheme,
      priority: templateTarget.priority,
      timeoutMs: templateTarget.timeoutMs,
      retryPolicy: templateTarget.retryPolicy,
      fallbackPolicy: templateTarget.fallbackPolicy,
      circuitBreakerPolicy: templateTarget.circuitBreakerPolicy,
      headerOverrides: templateTarget.headerOverrides,
      updatedAt: now(),
      credentials: templateCredential ? [{ ...templateCredential }] : [],
      modelBindings,
    });
  }

  const modelPolicies = [...policyPatterns.entries()].map(([modelPattern, route]) => ({
    id: modelPattern,
    modelPattern,
    primary: route,
  }));

  const snapshot: GatewayProjectRuntimeSnapshot = {
    organizationId: 'operator',
    projectId: 'managed-models',
    enabled: true,
    config: { providers: [], modelPolicies },
    observability: { traceCapture: { mode: 'off' } },
    plugins: [],
    usagePolicies: [],
    updatedAt: now(),
    targets: snapshotTargets,
  };

  return createManagedProviderProject({ snapshot, credentials: input.credentials });
}

function validateTargetShape(
  target: ManagedProviderTargetInput,
  routings: readonly NormalizedRouting[],
): void {
  if (!target.id.trim()) throw new ManagedProviderProjectionError('operator target requires an id');
  if (!target.provider.trim()) {
    throw new ManagedProviderProjectionError(`operator target ${target.id} requires a provider`);
  }
  if (!target.driverId.trim()) {
    throw new ManagedProviderProjectionError(`operator target ${target.id} requires a driverId`);
  }
  if (routings.length === 0) {
    throw new ManagedProviderProjectionError(
      `operator target ${target.id} requires at least one model routing`,
    );
  }
  if (!target.routings && target.publicModels.length !== target.upstreamModels.length) {
    throw new ManagedProviderProjectionError(
      `operator target ${target.id} requires parallel publicModels and upstreamModels`,
    );
  }
}

function validateModelPair(publicModel: string, upstreamModel: string, targetId: string): void {
  if (!publicModel.startsWith('provon/')) {
    throw new ManagedProviderProjectionError(
      `operator target ${targetId} public model ${publicModel} must use the provon/ namespace`,
    );
  }
  if (!upstreamModel.trim()) {
    throw new ManagedProviderProjectionError(
      `operator target ${targetId} requires a vendor model for ${publicModel}`,
    );
  }
}
