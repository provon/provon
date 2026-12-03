import { normalizeGatewayConfig, type GatewayProviderSecret } from '../settings/schema.js';
import { defaultGatewayProviderRegistry } from '../providers/registry.js';
import { expandGatewayModelPolicyRule } from './model-policy.js';
import type { GatewayProjectRuntimeSnapshot, GatewayUpstream } from './types.js';
import type { GatewayProviderFeature } from '../providers/types.js';

/**
 * The single provider project served from deployment configuration rather than
 * the metadata store: the managed `provon/*` models. It is one static snapshot
 * with real vendor targets; consumer requests reach it in-process. The snapshot
 * never carries business plugins or usage policies.
 */
export interface ManagedProviderProject {
  readonly snapshot: GatewayProjectRuntimeSnapshot;
  /** Returns the configured vendor credential for a snapshot secret reference. */
  resolveCredential(secretRef: string): GatewayProviderSecret | null;
  /** Conservative public caps for an alias, or null when the alias is not served. */
  modelCaps(alias: string): ManagedModelCaps | null;
  /** All served public models. */
  models(): ManagedModelCaps[];
}

export interface ManagedModelCaps {
  /** Public model id including the `provon/` namespace. */
  id: string;
  inputCapTokens: number;
  outputCapTokens: number;
  features: readonly GatewayProviderFeature[];
}

export interface ManagedProviderProjectInput {
  /** Raw `GatewayProjectRuntimeSnapshot` JSON from deployment configuration. */
  snapshot: unknown;
  /** Maps each target credential `secret` reference to its vendor credential. */
  credentials: Record<string, GatewayProviderSecret>;
}

const PLATFORM_PROVIDER = 'provon';

/**
 * Builds and validates the managed provider project. Every failure is a startup
 * error: a misconfigured managed model must never serve partially.
 */
export function createManagedProviderProject(
  input: ManagedProviderProjectInput,
): ManagedProviderProject {
  const snapshot = validateSnapshot(input.snapshot);
  snapshot.config = normalizeGatewayConfig(snapshot.config);
  validateManagedPolicies(snapshot);

  for (const target of snapshot.targets) {
    for (const credential of target.credentials) {
      if (credential.enabled && !input.credentials[credential.secret])
        throw new Error(`Missing credential binding: ${credential.secret}`);
    }
  }

  const capsById = new Map<string, ManagedModelCaps>();
  for (const model of projectModels(snapshot)) capsById.set(model.id, model);

  return {
    snapshot,
    resolveCredential: (secretRef) => input.credentials[secretRef] ?? null,
    modelCaps: (alias) => {
      const normalized = alias.trim().toLowerCase();
      return capsById.get(normalized) ?? null;
    },
    models: () => [...capsById.values()],
  };
}

function validateSnapshot(value: unknown): GatewayProjectRuntimeSnapshot {
  const project = value as Partial<GatewayProjectRuntimeSnapshot> | null;
  if (
    !project ||
    !project.organizationId ||
    !project.projectId ||
    typeof project.enabled !== 'boolean' ||
    !project.config ||
    !Array.isArray(project.targets) ||
    !Array.isArray(project.plugins) ||
    !Array.isArray(project.usagePolicies)
  )
    throw new Error('Managed provider project must be a GatewayProjectRuntimeSnapshot');
  if (
    project.plugins.length ||
    project.usagePolicies.length ||
    project.observability?.traceCapture?.mode !== 'off'
  )
    throw new Error(
      'Managed provider project must not contain business usage policies, plugins or trace persistence',
    );

  const targetIds = new Set<string>();
  for (const target of project.targets) {
    if (!target.id || targetIds.has(target.id))
      throw new Error('Duplicate or missing managed provider target id');
    targetIds.add(target.id);
    if (target.provider === PLATFORM_PROVIDER || target.driverId === PLATFORM_PROVIDER)
      throw new Error('Managed provider targets cannot recurse into the platform provider');
    if (target.authType !== 'byok')
      throw new Error(`Preset provider target ${target.id} must use resolved vendor credentials`);
    if (!defaultGatewayProviderRegistry.driver(target.driverId))
      throw new Error(`Unknown driver ${target.driverId}`);
    for (const [name, value] of Object.entries(target.headerOverrides ?? {})) {
      if (/authorization|api.key|token|secret/i.test(name))
        throw new Error(`Secret header ${name} belongs in credential bindings`);
      if (typeof value !== 'string') throw new Error('Header values must be strings');
    }
    const credentialIds = new Set<string>();
    for (const credential of target.credentials) {
      if (!credential.id || credentialIds.has(credential.id) || !credential.secret)
        throw new Error(`Duplicate/missing credential binding on target ${target.id}`);
      credentialIds.add(credential.id);
    }
    for (const binding of target.modelBindings) {
      if (
        binding.enabled &&
        (!Number.isSafeInteger(binding.contextWindow) ||
          (binding.contextWindow ?? 0) <= 0 ||
          !Number.isSafeInteger(binding.maxOutputTokens) ||
          (binding.maxOutputTokens ?? 0) <= 0 ||
          (binding.maxOutputTokens ?? 0) > (binding.contextWindow ?? 0))
      )
        throw new Error(`Binding ${binding.id} requires valid contextWindow and maxOutputTokens`);
    }
  }
  return project as GatewayProjectRuntimeSnapshot;
}

/**
 * Managed model rules beyond what the shared normalizer can see: a public
 * alias is exact and unqualified, never substitutes another logical model, and
 * every primary/fallback route resolves to an enabled target with an enabled
 * binding for that model.
 */
function validateManagedPolicies(project: GatewayProjectRuntimeSnapshot): void {
  for (const rule of project.config.modelPolicies ?? []) {
    const pattern = rule.modelPattern.trim().toLowerCase();
    if (
      !pattern.startsWith(`${PLATFORM_PROVIDER}/`) ||
      pattern.includes('*') ||
      pattern.includes(',')
    )
      throw new Error(
        `Model policy ${rule.id} must use an exact ${PLATFORM_PROVIDER}/<alias> pattern`,
      );
    if (rule.substitutions?.length)
      throw new Error('Managed models do not substitute a different model');
    if ((rule.primary.gatewayModelId ?? pattern) !== pattern)
      throw new Error(`Model policy ${rule.id} primary model must equal its public alias`);
    for (const route of [rule.primary, ...(rule.fallbacks ?? [])]) {
      const targets = project.targets.filter(
        (target) =>
          target.enabled &&
          target.provider === route.provider &&
          (!route.targetId || target.id === route.targetId),
      );
      if (!targets.length)
        throw new Error(
          `Model policy ${rule.id} refers to an unknown or disabled target ${route.provider}/${route.targetId ?? ''}`,
        );
      const hasBinding = targets.some((target) =>
        target.modelBindings.some(
          (binding) => binding.enabled && binding.gatewayModelId === pattern,
        ),
      );
      if (!hasBinding)
        throw new Error(
          `Model policy ${rule.id} has no enabled ${pattern} binding on ${route.provider}/${route.targetId ?? ''}`,
        );
    }
  }
}

function projectModels(project: GatewayProjectRuntimeSnapshot): ManagedModelCaps[] {
  if (!project.enabled) return [];
  const models: ManagedModelCaps[] = [];
  for (const rule of project.config.modelPolicies ?? []) {
    const bindings = expandGatewayModelPolicyRule(rule).flatMap((route) =>
      project.targets
        .filter(
          (target) =>
            target.enabled &&
            target.provider === route.provider &&
            (!route.targetId || target.id === route.targetId),
        )
        .flatMap((target) =>
          target.modelBindings.filter(
            (binding) =>
              binding.enabled &&
              binding.gatewayModelId === (route.gatewayModelId ?? rule.modelPattern),
          ),
        ),
    );
    if (!bindings.length) continue;
    models.push({
      id: rule.modelPattern.trim().toLowerCase(),
      inputCapTokens: Math.min(...bindings.map((binding) => binding.contextWindow!)),
      outputCapTokens: Math.min(...bindings.map((binding) => binding.maxOutputTokens!)),
      features: intersection(bindings.map((binding) => binding.features)),
    });
  }
  return models;
}

function intersection(
  featureSets: readonly (readonly GatewayProviderFeature[])[],
): readonly GatewayProviderFeature[] {
  const [first, ...rest] = featureSets;
  if (!first) return [];
  return first.filter((feature) => rest.every((features) => features.includes(feature)));
}

/** Public model ids served by the managed provider project; Auto Router is project-owned. */
export function managedProviderModelIds(project: ManagedProviderProject): string[] {
  return project.models().map((model) => model.id);
}

export function isManagedModelReference(raw: string | null | undefined): boolean {
  return (raw ?? '').trim().toLowerCase().startsWith('provon/');
}

export type { GatewayUpstream };
