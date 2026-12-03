/**
 * Cross-request MCP runtime state for the Cloudflare Worker.
 *
 * A Worker isolate is ephemeral: a module-level Map would be shed between
 * requests, would not be shared across isolates, and would let a principal's
 * state survive a deploy in only one colo. This module owns the two things
 * that MUST outlive a single request and stay serialized per key:
 *
 *   1. **Authorization snapshot** — the per-principal access decision minted
 *      against a policy revision (all tools, an explicit name set, or deny).
 *      On the hot path the gateway reads the live policy revision from D1 (one
 *      indexed row) and asks this object for the snapshot: when its
 *      `policyVersion` matches, the decision is still authoritative and the
 *      policies table is not read. Only when versions diverge does the gateway
 *      re-adjudicate from D1 and adopt a fresh snapshot here.
 *   2. **Fixed-window rate limiting** — per (principal, tool) request counters,
 *      atomically incremented inside the DO storage transaction. The tool-call
 *      op returns the rate decision and the cached authorization in ONE
 *      transaction / one DO round trip.
 *
 * The storage logic below is deliberately written against a tiny
 * transactional-storage interface so it is unit-testable without workerd; the
 * Durable Object class in `mcp/state/runtime-state-do.ts` adapts the real
 * `DurableObjectStorage` to it.
 */

import type { McpDenyReason } from '@provon/mcp/policies';

/**
 * The compact access decision cached per principal. `allTools` mirrors an
 * allow policy with an unscoped tool set; otherwise the explicit name set is
 * carried. Default-allowed hosted tools are NOT part of the snapshot — they
 * are static registry knowledge the gateway applies independently.
 */
export type McpToolAuthorization =
  | { outcome: 'allow'; allTools: boolean; toolNames: string[] }
  | { outcome: 'deny'; reason: McpDenyReason };

interface AuthorizationSnapshot {
  policyVersion: number;
  authorization: McpToolAuthorization;
  mintedAtMs: number;
}

export interface McpRateLimitDecision {
  readonly allowed: boolean;
  readonly retryAfterMs: number;
}

/**
 * The minimal transactional storage the state logic needs. Durable Object
 * storage satisfies this shape; tests supply an in-memory fake.
 */
export interface McpRuntimeTransaction {
  get<T>(key: string): Promise<T | undefined>;
  put(values: Record<string, unknown>): Promise<void>;
}

export interface McpRuntimeStorage {
  transaction<T>(fn: (tx: McpRuntimeTransaction) => Promise<T>): Promise<T>;
}

export interface McpRateWindowInput {
  key: string;
  nowMs: number;
  windowMs: number;
  limit: number;
}

/**
 * Which adjudication the cached decision answers. Invoke decisions are scoped
 * to one tool because tool-scoped deny policies must not leak across tools;
 * the read decision is principal-wide.
 */
export type McpDecisionScope = { kind: 'read' } | { kind: 'invoke'; toolName: string };

export type McpRuntimeStateOp =
  | {
      op: 'readDecision';
      principalKey: string;
      policyVersion: number;
      scope: McpDecisionScope;
    }
  | {
      op: 'consumeRateAndReadDecision';
      principalKey: string;
      policyVersion: number;
      scope: McpDecisionScope;
      rate: McpRateWindowInput;
    }
  | {
      op: 'adoptDecision';
      principalKey: string;
      policyVersion: number;
      scope: McpDecisionScope;
      authorization: McpToolAuthorization;
      nowMs: number;
    };

export type McpRuntimeStateResult =
  | { decision: McpToolAuthorization | null }
  | { decision: McpToolAuthorization | null; allowed: boolean; retryAfterMs: number }
  | Record<string, never>;

interface RateWindow {
  windowStartMs: number;
  count: number;
}

function snapshotKey(principalKey: string, scope: McpDecisionScope): string {
  return scope.kind === 'read'
    ? `snapshot:read:${principalKey}`
    : `snapshot:invoke:${principalKey}:${encodeURIComponent(scope.toolName)}`;
}

function rateWindowKey(key: string): string {
  return `rate:${key}`;
}

/**
 * Pure storage logic for the project-keyed runtime state. Constructed inside
 * the Durable Object; every mutating op runs in a single storage transaction
 * so the read-compare-write for rate windows is atomic per key.
 */
export class McpRuntimeStateStorage {
  constructor(private readonly storage: McpRuntimeStorage) {}

  handle(op: McpRuntimeStateOp): Promise<McpRuntimeStateResult> {
    switch (op.op) {
      case 'readDecision':
        return this.storage.transaction(async (tx) => ({
          decision: this.matchingAuthorization(
            await tx.get<AuthorizationSnapshot>(snapshotKey(op.principalKey, op.scope)),
            op.policyVersion,
          ),
        }));
      case 'consumeRateAndReadDecision':
        return this.storage.transaction(async (tx) => {
          const snapshot = await tx.get<AuthorizationSnapshot>(
            snapshotKey(op.principalKey, op.scope),
          );
          const rate = await this.consumeRate(tx, op.rate);
          return {
            decision: this.matchingAuthorization(snapshot, op.policyVersion),
            ...rate,
          };
        });
      case 'adoptDecision':
        return this.storage.transaction(async (tx) => {
          const snapshot: AuthorizationSnapshot = {
            policyVersion: op.policyVersion,
            authorization: op.authorization,
            mintedAtMs: op.nowMs,
          };
          await tx.put({ [snapshotKey(op.principalKey, op.scope)]: snapshot });
          return {};
        });
    }
  }

  private matchingAuthorization(
    snapshot: AuthorizationSnapshot | undefined,
    policyVersion: number,
  ): McpToolAuthorization | null {
    return snapshot && snapshot.policyVersion === policyVersion ? snapshot.authorization : null;
  }

  private async consumeRate(
    tx: McpRuntimeTransaction,
    input: McpRateWindowInput,
  ): Promise<McpRateLimitDecision> {
    const key = rateWindowKey(input.key);
    const existing = await tx.get<RateWindow>(key);
    if (!existing || input.nowMs - existing.windowStartMs >= input.windowMs) {
      await tx.put({ [key]: { windowStartMs: input.nowMs, count: 1 } satisfies RateWindow });
      return { allowed: true, retryAfterMs: 0 };
    }
    if (existing.count < input.limit) {
      await tx.put({
        [key]: { windowStartMs: existing.windowStartMs, count: existing.count + 1 },
      });
      return { allowed: true, retryAfterMs: 0 };
    }
    return {
      allowed: false,
      retryAfterMs: input.windowMs - (input.nowMs - existing.windowStartMs),
    };
  }
}

/** Client side: the tool gateway talks to the project-keyed DO through this seam. */
export interface McpRuntimeStateClient {
  /**
   * Read the principal's cached decision for the live policy revision.
   * Returns null when no current snapshot exists — the caller adjudicates from
   * D1 and adopts the result.
   */
  readDecision(input: {
    projectId: string;
    principalKey: string;
    policyVersion: number;
    scope: McpDecisionScope;
  }): Promise<McpToolAuthorization | null>;
  /**
   * Atomically consume one rate-limit unit and read the cached decision in the
   * same DO round trip used by every tools/call.
   */
  consumeRateAndReadDecision(input: {
    projectId: string;
    principalKey: string;
    policyVersion: number;
    scope: McpDecisionScope;
    rate: McpRateWindowInput;
  }): Promise<{ decision: McpToolAuthorization | null; rate: McpRateLimitDecision }>;
  /** Persist the freshly adjudicated decision for the principal. */
  adoptDecision(input: {
    projectId: string;
    principalKey: string;
    policyVersion: number;
    scope: McpDecisionScope;
    authorization: McpToolAuthorization;
    nowMs: number;
  }): Promise<void>;
}

/**
 * Outbound dispatcher for the project-keyed DO namespace. Kept thin: the DO is
 * keyed by `projectId`, and every call is a single JSON `fetch` to the DO's
 * internal handler.
 */
export interface McpRuntimeStateDispatcher {
  dispatch(projectId: string, op: McpRuntimeStateOp): Promise<McpRuntimeStateResult>;
}

export function createMcpRuntimeStateClient(
  dispatcher: McpRuntimeStateDispatcher,
): McpRuntimeStateClient {
  return {
    async readDecision({ projectId, principalKey, policyVersion, scope }) {
      const result = await dispatcher.dispatch(projectId, {
        op: 'readDecision',
        principalKey,
        policyVersion,
        scope,
      });
      if (!('decision' in result))
        throw new Error('MCP runtime state returned an unexpected result');
      return result.decision;
    },
    async consumeRateAndReadDecision({ projectId, principalKey, policyVersion, scope, rate }) {
      const result = await dispatcher.dispatch(projectId, {
        op: 'consumeRateAndReadDecision',
        principalKey,
        policyVersion,
        scope,
        rate,
      });
      if (!('decision' in result) || !('allowed' in result)) {
        throw new Error('MCP runtime state returned an unexpected result');
      }
      return {
        decision: result.decision,
        rate: { allowed: result.allowed, retryAfterMs: result.retryAfterMs },
      };
    },
    async adoptDecision({ projectId, principalKey, policyVersion, scope, authorization, nowMs }) {
      await dispatcher.dispatch(projectId, {
        op: 'adoptDecision',
        principalKey,
        policyVersion,
        scope,
        authorization,
        nowMs,
      });
    },
  };
}
