import { normalizeProviderName } from '../providers/manifest-registry.js';
import type { GatewayRoutingTarget } from './resolve.js';

/**
 * Where a rule sends a request. A policy names the Gateway model id a target
 * must bind; it never names an upstream model, which each target takes from its
 * own model binding.
 */
export interface GatewayModelPolicyTarget {
  provider: string;
  targetId?: string;
  gatewayModelId?: string;
}

/** A same-model fallback inherits the rule's Gateway model id; it cannot name one. */
export type GatewayModelPolicyFallbackTarget = Omit<GatewayModelPolicyTarget, 'gatewayModelId'>;

/** A deliberately different model a rule may fall back to. */
export type GatewayModelPolicySubstitutionTarget = GatewayModelPolicyTarget & {
  gatewayModelId: string;
};

export interface GatewayModelPolicyRule {
  id: string;
  modelPattern: string;
  primary: GatewayModelPolicyTarget;
  /** Other targets that must serve the rule's model, tried in order. */
  fallbacks?: GatewayModelPolicyFallbackTarget[];
  /** Targets that deliberately serve a different model, tried after `fallbacks`. */
  substitutions?: GatewayModelPolicySubstitutionTarget[];
}

/**
 * Normalizes configured rules. A rule that cannot be read is rejected with the
 * offending position: silently dropping it would leave the stored policy
 * narrower than what the caller wrote, and no consumer could tell.
 */
export function normalizeGatewayModelPolicyRules(value: unknown): GatewayModelPolicyRule[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('model policies must be an array of rules');

  const result: GatewayModelPolicyRule[] = [];
  const seenIds = new Set<string>();
  const seenPatterns = new Set<string>();

  for (const [index, raw] of value.entries()) {
    const position = `model policy rule ${index + 1}`;
    if (!isRecord(raw)) throw new Error(`${position}: must be an object`);
    rejectRetiredField(raw, 'sameModelRecovery', position, 'fallbacks');
    rejectRetiredField(raw, 'modelSubstitution', position, 'substitutions');
    rejectRetiredField(raw, 'model', position, 'modelPattern');

    const modelPattern = stringValue(raw.modelPattern, '').trim().toLowerCase();
    if (!modelPattern) throw new Error(`${position}: "modelPattern" is required`);
    if (seenPatterns.has(modelPattern)) {
      throw new Error(`${position}: duplicate modelPattern "${modelPattern}"`);
    }
    seenPatterns.add(modelPattern);

    const primary = normalizeGatewayModelPolicyPrimary(raw.primary, position);

    const idBase = stringValue(raw.id, '').trim() || modelPattern;
    const id = normalizedPolicyId(idBase) || 'policy';
    if (seenIds.has(id)) throw new Error(`${position}: duplicate id "${id}"`);
    seenIds.add(id);

    const fallbacks = normalizeGatewayModelPolicyFallbacks(raw.fallbacks, position);
    const substitutions = normalizeGatewayModelPolicySubstitutions(raw.substitutions, position);

    result.push({
      id,
      modelPattern,
      primary,
      ...(fallbacks.length > 0 ? { fallbacks } : {}),
      ...(substitutions.length > 0 ? { substitutions } : {}),
    });
  }

  return result;
}

export function matchGatewayModelPolicyRule(
  rules: readonly GatewayModelPolicyRule[] | null | undefined,
  model: string | null | undefined,
): GatewayModelPolicyRule | null {
  const normalizedModel = stringValue(model, '').trim().toLowerCase();
  if (!normalizedModel) return null;
  return (
    rules?.find((rule) => modelPolicyPatternMatches(rule.modelPattern, normalizedModel)) ?? null
  );
}

/**
 * Expands a matched rule into the attempt order: primary, same-model fallbacks,
 * then model substitutions. A fallback inherits the primary's Gateway model id,
 * so it resolves against a binding for the same logical model rather than
 * against whichever model the request happened to name. Targets that resolve to
 * the same provider, Provider Key and effective model are dropped, keeping the
 * first occurrence; substitutions of a different model stay distinct.
 */
export function expandGatewayModelPolicyRule(
  rule: GatewayModelPolicyRule,
  requestedModel?: string | null,
): GatewayRoutingTarget[] {
  const targets: GatewayRoutingTarget[] = [];
  const seen = new Set<string>();
  const primary = rule.primary;
  const ruleModel = normalizedModelId(primary.gatewayModelId ?? requestedModel);

  appendRoutingTarget(targets, seen, ruleModel, primary);

  for (const fallback of rule.fallbacks ?? []) {
    appendRoutingTarget(targets, seen, ruleModel, {
      provider: fallback.provider,
      ...(fallback.targetId ? { targetId: fallback.targetId } : {}),
      ...(primary.gatewayModelId ? { gatewayModelId: primary.gatewayModelId } : {}),
    });
  }

  for (const substitution of rule.substitutions ?? []) {
    appendRoutingTarget(
      targets,
      seen,
      normalizedModelId(substitution.gatewayModelId),
      substitution,
    );
  }

  return targets;
}

interface NormalizedPolicyTarget {
  provider: string;
  targetId?: string;
  gatewayModelId?: string;
}

function normalizeGatewayModelPolicyPrimary(
  value: unknown,
  position: string,
): GatewayModelPolicyTarget {
  if (!isRecord(value)) throw new Error(`${position}: "primary" must be a target`);
  rejectRetiredField(value, 'model', position, 'gatewayModelId', 'primary');
  const target = normalizePolicyTarget(value);
  if (!target) throw new Error(`${position}: primary requires a "provider"`);
  return target;
}

function normalizeGatewayModelPolicyFallbacks(
  value: unknown,
  position: string,
): GatewayModelPolicyFallbackTarget[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${position}: "fallbacks" must be an array`);
  return value.map((raw, index) => {
    const label = `fallback ${index + 1}`;
    if (!isRecord(raw)) throw new Error(`${position}: ${label} must be a target`);
    rejectRetiredField(raw, 'model', position, 'substitutions', label);
    // A fallback serves the rule's own model, so naming any model is a
    // contradiction, not an override we can quietly ignore.
    rejectRetiredField(raw, 'gatewayModelId', position, 'substitutions', label);
    const target = normalizePolicyTarget(raw);
    if (!target) throw new Error(`${position}: ${label} requires a "provider"`);
    return {
      provider: target.provider,
      ...(target.targetId ? { targetId: target.targetId } : {}),
    };
  });
}

function normalizeGatewayModelPolicySubstitutions(
  value: unknown,
  position: string,
): GatewayModelPolicySubstitutionTarget[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${position}: "substitutions" must be an array`);
  return value.map((raw, index) => {
    const label = `substitution ${index + 1}`;
    if (!isRecord(raw)) throw new Error(`${position}: ${label} must be a target`);
    rejectRetiredField(raw, 'model', position, 'gatewayModelId', label);
    const target = normalizePolicyTarget(raw);
    if (!target) throw new Error(`${position}: ${label} requires a "provider"`);
    if (!target.gatewayModelId) {
      throw new Error(`${position}: ${label} requires "gatewayModelId"`);
    }
    return { ...target, gatewayModelId: target.gatewayModelId };
  });
}

function normalizePolicyTarget(value: Record<string, unknown>): NormalizedPolicyTarget | null {
  const provider = normalizeProviderName(stringValue(value.provider, ''));
  if (!provider) return null;
  const targetId = stringValue(value.targetId, '').trim();
  const gatewayModelId = stringValue(value.gatewayModelId, '').trim();
  return {
    provider,
    ...(targetId ? { targetId } : {}),
    ...(gatewayModelId ? { gatewayModelId } : {}),
  };
}

function appendRoutingTarget(
  targets: GatewayRoutingTarget[],
  seen: Set<string>,
  effectiveModelId: string,
  target: GatewayModelPolicyTarget,
): void {
  const provider = normalizeProviderName(target.provider);
  if (!provider) return;
  const key = `${provider}:${target.targetId ?? ''}:${effectiveModelId}`;
  if (seen.has(key)) return;
  seen.add(key);
  const gatewayModelId = target.gatewayModelId || effectiveModelId;
  targets.push({
    provider,
    ...(target.targetId ? { targetId: target.targetId } : {}),
    ...(gatewayModelId ? { gatewayModelId } : {}),
  });
}

/**
 * The Gateway model id a request for `model` resolves bindings against. Mirrors
 * the resolver's comparison set so a policy and the routing targets it expands
 * into agree on what "the same model" means.
 */
function normalizedModelId(model: string | null | undefined): string {
  return stringValue(model, '').trim().toLowerCase();
}

function rejectRetiredField(
  value: unknown,
  field: string,
  position: string,
  replacement: string,
  label?: string,
): void {
  if (!isRecord(value) || value[field] === undefined) return;
  throw new Error(
    `${position}: ${label ? `${label} ` : ''}"${field}" is not supported; use "${replacement}"`,
  );
}

function modelPolicyPatternMatches(pattern: string, model: string): boolean {
  const normalizedPattern = pattern.trim().toLowerCase();
  if (!normalizedPattern) return false;
  if (normalizedPattern === '*') return true;
  const escaped = normalizedPattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i').test(model);
}

function normalizedPolicyId(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
