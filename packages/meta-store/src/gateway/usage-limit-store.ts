import type { GatewayDb } from '../db/scopes.js';
import { and, asc, eq, isNull, or } from 'drizzle-orm';
import { createGatewayUsagePolicyId } from '@provon/gateway/usage/usage-ids';
import {
  gatewayUsagePolicyMatches,
  type GatewayRuntimeUsagePolicyStore,
  type GatewayUsagePolicy,
  type GatewayUsagePolicyStore,
} from '@provon/gateway/usage/limits';
import { usdNanosToUsd, usdToUsdNanos } from '@provon/model-pricing/usd-nanos';

import { gatewayUsagePolicies } from '../schema/gateway-usage-limits.js';

export interface DrizzleGatewayUsagePolicyStoreOptions {
  db: GatewayDb;
}

export class DrizzleGatewayUsagePolicyStore
  implements GatewayUsagePolicyStore, GatewayRuntimeUsagePolicyStore
{
  constructor(private readonly db: GatewayDb) {}

  async listPolicies(input: Parameters<GatewayUsagePolicyStore['listPolicies']>[0]) {
    const predicates = [
      eq(gatewayUsagePolicies.orgId, input.organizationId),
      isNull(gatewayUsagePolicies.deletedAt),
    ];
    if (input.projectId !== undefined) {
      predicates.push(
        input.projectId === null
          ? isNull(gatewayUsagePolicies.projectId)
          : eq(gatewayUsagePolicies.projectId, input.projectId),
      );
    }
    if (input.apiKeyId !== undefined) {
      predicates.push(
        input.apiKeyId === null
          ? isNull(gatewayUsagePolicies.apiKeyId)
          : eq(gatewayUsagePolicies.apiKeyId, input.apiKeyId),
      );
    }
    if (input.metric) predicates.push(eq(gatewayUsagePolicies.metric, input.metric));
    if (input.mode) predicates.push(eq(gatewayUsagePolicies.mode, input.mode));
    const rows = await this.db
      .select()
      .from(gatewayUsagePolicies)
      .where(and(...predicates))
      .orderBy(asc(gatewayUsagePolicies.apiKeyId), asc(gatewayUsagePolicies.metric));
    return rows.map(mapPolicy);
  }

  async createPolicy(input: Parameters<GatewayUsagePolicyStore['createPolicy']>[0]) {
    const now = Date.now();
    const row: typeof gatewayUsagePolicies.$inferInsert = {
      id: createGatewayUsagePolicyId(),
      orgId: input.organizationId,
      projectId: input.projectId ?? null,
      apiKeyId: input.apiKeyId ?? null,
      model: input.model ?? null,
      metric: input.metric,
      mode: input.mode,
      ...limitColumnsForMetric(input.metric, input.limitValue),
      windowPolicy: input.windowPolicy,
      customWindowSeconds: input.customWindowSeconds ?? null,
      timezone: 'UTC',
      enabled: input.enabled ?? true,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    await this.db.insert(gatewayUsagePolicies).values(row);
    return mapPolicy(row as typeof gatewayUsagePolicies.$inferSelect);
  }

  async updatePolicy(input: Parameters<GatewayUsagePolicyStore['updatePolicy']>[0]) {
    const updates: Partial<typeof gatewayUsagePolicies.$inferInsert> = {
      updatedAt: Date.now(),
    };
    if (input.enabled !== undefined) updates.enabled = input.enabled;
    if (input.windowPolicy !== undefined) updates.windowPolicy = input.windowPolicy;
    if (input.customWindowSeconds !== undefined) {
      updates.customWindowSeconds = input.customWindowSeconds;
    }
    const predicates = [
      eq(gatewayUsagePolicies.id, input.policyId),
      eq(gatewayUsagePolicies.orgId, input.organizationId),
      isNull(gatewayUsagePolicies.deletedAt),
    ];
    if (input.projectId !== undefined) {
      predicates.push(
        input.projectId === null
          ? isNull(gatewayUsagePolicies.projectId)
          : eq(gatewayUsagePolicies.projectId, input.projectId),
      );
    }
    if (input.apiKeyId !== undefined) {
      predicates.push(
        input.apiKeyId === null
          ? isNull(gatewayUsagePolicies.apiKeyId)
          : eq(gatewayUsagePolicies.apiKeyId, input.apiKeyId),
      );
    }
    if (input.limitValue !== undefined) {
      const existing = await this.db
        .select({ metric: gatewayUsagePolicies.metric })
        .from(gatewayUsagePolicies)
        .where(and(...predicates))
        .limit(1)
        .then((rows) => rows[0]);
      if (!existing) throw new Error(`Gateway usage policy not found: ${input.policyId}`);
      Object.assign(updates, limitColumnsForMetric(existing.metric, input.limitValue));
    }
    const row = await this.db
      .update(gatewayUsagePolicies)
      .set(updates)
      .where(and(...predicates))
      .returning()
      .then((rows) => rows[0]);
    if (!row) throw new Error(`Gateway usage policy not found: ${input.policyId}`);
    return mapPolicy(row);
  }

  async deletePolicy(input: Parameters<GatewayUsagePolicyStore['deletePolicy']>[0]) {
    const predicates = [
      eq(gatewayUsagePolicies.id, input.policyId),
      eq(gatewayUsagePolicies.orgId, input.organizationId),
      isNull(gatewayUsagePolicies.deletedAt),
    ];
    if (input.projectId !== undefined) {
      predicates.push(
        input.projectId === null
          ? isNull(gatewayUsagePolicies.projectId)
          : eq(gatewayUsagePolicies.projectId, input.projectId),
      );
    }
    if (input.apiKeyId !== undefined) {
      predicates.push(
        input.apiKeyId === null
          ? isNull(gatewayUsagePolicies.apiKeyId)
          : eq(gatewayUsagePolicies.apiKeyId, input.apiKeyId),
      );
    }
    await this.db
      .update(gatewayUsagePolicies)
      .set({ enabled: false, deletedAt: Date.now(), updatedAt: Date.now() })
      .where(and(...predicates));
  }

  async listActivePolicies(input: {
    organizationId: string;
    projectId: string;
    apiKeyId: string | null;
    model?: string | null;
    nowMs: number;
  }): Promise<GatewayUsagePolicy[]> {
    const modelPredicate =
      input.model === undefined
        ? null
        : input.model === null
          ? isNull(gatewayUsagePolicies.model)
          : or(isNull(gatewayUsagePolicies.model), eq(gatewayUsagePolicies.model, input.model));
    const rows = await this.db
      .select()
      .from(gatewayUsagePolicies)
      .where(
        and(
          eq(gatewayUsagePolicies.orgId, input.organizationId),
          eq(gatewayUsagePolicies.enabled, true),
          isNull(gatewayUsagePolicies.deletedAt),
          or(
            isNull(gatewayUsagePolicies.projectId),
            eq(gatewayUsagePolicies.projectId, input.projectId),
          ),
          input.apiKeyId === null
            ? isNull(gatewayUsagePolicies.apiKeyId)
            : or(
                isNull(gatewayUsagePolicies.apiKeyId),
                eq(gatewayUsagePolicies.apiKeyId, input.apiKeyId),
              ),
          ...(modelPredicate ? [modelPredicate] : []),
        ),
      )
      .orderBy(asc(gatewayUsagePolicies.apiKeyId), asc(gatewayUsagePolicies.metric));
    return rows.map(mapPolicy).filter((policy) => gatewayUsagePolicyMatches(policy, input));
  }

  async listRuntimePolicies(input: {
    organizationId: string;
    projectId?: string;
    nowMs: number;
  }): Promise<GatewayUsagePolicy[]> {
    void input.nowMs;
    const rows = await this.db
      .select()
      .from(gatewayUsagePolicies)
      .where(
        and(
          eq(gatewayUsagePolicies.orgId, input.organizationId),
          eq(gatewayUsagePolicies.enabled, true),
          isNull(gatewayUsagePolicies.deletedAt),
          ...(input.projectId === undefined
            ? []
            : [
                or(
                  isNull(gatewayUsagePolicies.projectId),
                  eq(gatewayUsagePolicies.projectId, input.projectId),
                )!,
              ]),
        ),
      )
      .orderBy(asc(gatewayUsagePolicies.apiKeyId), asc(gatewayUsagePolicies.metric));
    return rows.map(mapPolicy);
  }
}

export function createDrizzleGatewayUsagePolicyStore({
  db,
}: DrizzleGatewayUsagePolicyStoreOptions): GatewayUsagePolicyStore &
  GatewayRuntimeUsagePolicyStore {
  return new DrizzleGatewayUsagePolicyStore(db);
}

function mapPolicy(row: typeof gatewayUsagePolicies.$inferSelect): GatewayUsagePolicy {
  return {
    id: row.id,
    organizationId: row.orgId,
    projectId: row.projectId,
    apiKeyId: row.apiKeyId,
    model: row.model,
    metric: row.metric as GatewayUsagePolicy['metric'],
    mode: row.mode as GatewayUsagePolicy['mode'],
    limitValue: limitValueFromRow(row),
    windowPolicy: row.windowPolicy as GatewayUsagePolicy['windowPolicy'],
    customWindowSeconds: row.customWindowSeconds,
    timezone: row.timezone,
    enabled: row.enabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

function limitColumnsForMetric(
  metric: string,
  limitValue: number,
): Pick<typeof gatewayUsagePolicies.$inferInsert, 'limitUnits' | 'limitUsdNanos'> {
  if (!Number.isFinite(limitValue) || limitValue < 0) {
    throw new Error('Gateway usage policy limitValue must be non-negative');
  }
  if (metric === 'cost_usd') {
    return { limitUnits: null, limitUsdNanos: usdToUsdNanos(limitValue, 'limitValue') };
  }
  return { limitUnits: usageLimitUnits(limitValue), limitUsdNanos: null };
}

function limitValueFromRow(row: typeof gatewayUsagePolicies.$inferSelect): number {
  if (row.metric === 'cost_usd') return usdNanosToUsd(requiredLimit(row.limitUsdNanos));
  return requiredLimit(row.limitUnits);
}

function requiredLimit(value: number | null): number {
  if (value === null) throw new Error('Gateway usage policy has no limit value');
  return value;
}

function usageLimitUnits(value: number): number {
  const units = Math.round(value);
  if (!Number.isFinite(value) || value < 0 || !Number.isSafeInteger(units)) {
    throw new Error('Gateway usage policy limitValue must be a non-negative safe integer');
  }
  return units;
}
