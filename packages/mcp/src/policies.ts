/**
 * Explicit principal authorization for MCP access.
 *
 * Authorization is independent of tool publish state. Two principal kinds may be
 * granted allow/deny over servers and tool names:
 *   - user     — an individual (Workbench logged-in user)
 *   - api_key  — a project-scoped API key used by an external client
 *
 * Adjudication rules (R1–R4):
 *   R1  Collect the allow/deny policies that match this principal, action, and
 *       resource overlap, ordered by priority (highest first).
 *   R2  deny-overrides: ANY matched deny wins immediately.
 *   R3  Otherwise, if at least one allow matches, allow — narrowed to the
 *       requested resources.
 *   R4  Otherwise default-deny.
 *
 * Narrowing-only: a request may never widen what the allow set grants.
 * If the request names a server/tool that no allow policy covers, the request is
 * rejected even when some other resource was allowed.
 */

import { createPrefixedMcpId } from './identity/mcp-uuidv7.js';

export type McpPrincipalKind = 'user' | 'api_key';

export type McpEffect = 'allow' | 'deny';

export type McpAction = 'read' | 'invoke';

export interface McpPrincipal {
  kind: McpPrincipalKind;
  /** A user id or an API key id. */
  ref: string;
}

export interface McpAccessPolicy {
  id: string;
  projectId: string;
  effect: McpEffect;
  /** Higher priority is evaluated first. Under deny-overrides this orders matches. */
  priority: number;
  principal: McpPrincipal;
  /** `null` = all servers. For federation; hosted tools are always addressable. */
  serverIds: string[] | null;
  /** `null` = all tool names within scope. */
  toolNames: string[] | null;
  actions: McpAction[];
  createdBy: string | null;
}

/** A resource scope is either a wildcard ("all") or an explicit set of ids. */
export type McpResourceScope = 'all' | string[];

export interface McpAccessRequest {
  principal: McpPrincipal;
  /**
   * Explicit server subset the caller is asking about. `null` means "whatever I
   * am allowed to reach". When provided, every name must already be inside the
   * allow scope or the request is rejected as a widening attempt.
   */
  serverIds: string[] | null;
  toolNames: string[] | null;
  action: McpAction;
}

export type McpDenyReason =
  /** Default deny: no allow policy matched (and no deny matched). */
  | 'no_matching_policy'
  /** deny-overrides: an explicit deny matched the requested resources. */
  | 'explicit_deny'
  /** The request names a server/tool outside the allow scope. */
  | 'request_outside_allow';

export type McpAccessDecision =
  | {
      outcome: 'allow';
      serverScope: McpResourceScope;
      toolScope: McpResourceScope;
      matchedPolicyIds: string[];
    }
  | { outcome: 'deny'; reason: McpDenyReason; matchedPolicyIds: string[] };

export function createMcpAccessPolicyId(): string {
  return createPrefixedMcpId('mcpl');
}

function scopeOverlaps(scope: string[] | null, requested: string[] | null): boolean {
  // A null scope means "all", which overlaps any request.
  if (scope === null) return true;
  // A null request means "the caller did not narrow"; the policy still matches.
  if (requested === null) return true;
  return requested.some((name) => scope.includes(name));
}

function policyMatches(policy: McpAccessPolicy, request: McpAccessRequest): boolean {
  if (policy.principal.kind !== request.principal.kind) return false;
  if (policy.principal.ref !== request.principal.ref) return false;
  if (!policy.actions.includes(request.action)) return false;
  if (!scopeOverlaps(policy.serverIds, request.serverIds)) return false;
  if (!scopeOverlaps(policy.toolNames, request.toolNames)) return false;
  return true;
}

/** Merge matched allow scopes: a single `null` (all) collapses the union to `all`. */
function mergeAllowScopes(
  policies: McpAccessPolicy[],
  field: 'serverIds' | 'toolNames',
): McpResourceScope {
  const union = new Set<string>();
  for (const policy of policies) {
    const value = field === 'serverIds' ? policy.serverIds : policy.toolNames;
    if (value === null) return 'all';
    for (const id of value) union.add(id);
  }
  return [...union];
}

/**
 * Narrowing check: every explicitly requested resource must already be inside the
 * allow scope. Wildcard allow scopes admit anything.
 */
function requestIsWithinScope(scope: McpResourceScope, requested: string[] | null): boolean {
  if (requested === null) return true;
  if (scope === 'all') return true;
  return requested.every((name) => scope.includes(name));
}

export function evaluateMcpAccess(
  policies: McpAccessPolicy[],
  request: McpAccessRequest,
): McpAccessDecision {
  const matched = policies
    .filter((policy) => policyMatches(policy, request))
    .sort((a, b) => b.priority - a.priority);

  if (matched.length === 0) {
    return { outcome: 'deny', reason: 'no_matching_policy', matchedPolicyIds: [] };
  }

  const denies = matched.filter((policy) => policy.effect === 'deny');
  // R2: deny-overrides wins over any allow regardless of priority.
  if (denies.length > 0) {
    return {
      outcome: 'deny',
      reason: 'explicit_deny',
      matchedPolicyIds: matched.map((policy) => policy.id),
    };
  }

  const allows = matched.filter((policy) => policy.effect === 'allow');
  // R4: no allow matched -> default deny (deny policies were excluded above).
  if (allows.length === 0) {
    return {
      outcome: 'deny',
      reason: 'no_matching_policy',
      matchedPolicyIds: matched.map((policy) => policy.id),
    };
  }

  const serverScope = mergeAllowScopes(allows, 'serverIds');
  const toolScope = mergeAllowScopes(allows, 'toolNames');

  // Narrowing-only: the request may not widen beyond the allow scope.
  if (!requestIsWithinScope(serverScope, request.serverIds)) {
    return {
      outcome: 'deny',
      reason: 'request_outside_allow',
      matchedPolicyIds: matched.map((policy) => policy.id),
    };
  }
  if (!requestIsWithinScope(toolScope, request.toolNames)) {
    return {
      outcome: 'deny',
      reason: 'request_outside_allow',
      matchedPolicyIds: matched.map((policy) => policy.id),
    };
  }

  // R3: allow, recorded in priority order.
  return {
    outcome: 'allow',
    serverScope,
    toolScope,
    matchedPolicyIds: matched.map((policy) => policy.id),
  };
}
