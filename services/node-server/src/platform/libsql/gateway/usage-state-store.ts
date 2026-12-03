import type { Client, Transaction } from '@libsql/client';
import {
  InMemoryGatewayUsageRuntimeStateStore,
  gatewayUsageRuntimeStateKey,
  type GatewayUsageDecision,
  type GatewayUsagePolicy,
  type GatewayUsageReservation,
  type GatewayUsageRuntimeStateSnapshot,
  type GatewayUsageRuntimeStateStore,
} from '@provon/gateway/usage/limits';
import { withLibsqlWriteTransaction } from '../client.js';

interface StoredGatewayUsageRuntimeStateSnapshot extends GatewayUsageRuntimeStateSnapshot {
  version: 1;
}

const STATE_VERSION = 1;

export class LibsqlGatewayUsageStateStore implements GatewayUsageRuntimeStateStore {
  constructor(private readonly client: Client) {}

  async listPolicyUsage(input: Parameters<GatewayUsageRuntimeStateStore['listPolicyUsage']>[0]) {
    return withLibsqlWriteTransaction(this.client, async (transaction) => {
      const summaries = [];
      for (const [stateKey, policies] of policiesByStateKey(input.policies)) {
        const store = await readStore(transaction, stateKey);
        summaries.push(...(await store.listPolicyUsage({ policies, nowMs: input.nowMs })));
      }
      return summaries;
    });
  }

  async reserve(input: Parameters<GatewayUsageRuntimeStateStore['reserve']>[0]) {
    return withLibsqlWriteTransaction(this.client, async (transaction) => {
      const reservations: GatewayUsageReservation[] = [];
      const decisions: GatewayUsageDecision[] = [];
      for (const [stateKey, policies] of policiesByStateKey(input.policies)) {
        const store = await readStore(transaction, stateKey);
        const result = await store.reserve({ ...input, policies });
        if (!result.ok) return result;
        await writeStore(transaction, stateKey, store, input.nowMs);
        reservations.push(...result.reservations);
        decisions.push(...result.decisions);
      }
      return { ok: true as const, reservations, decisions };
    });
  }

  async settle(input: Parameters<GatewayUsageRuntimeStateStore['settle']>[0]): Promise<void> {
    await this.updateReservations(input.reservations, input.nowMs, (store, reservations) =>
      store.settle({ ...input, reservations }),
    );
  }

  async cancel(input: Parameters<GatewayUsageRuntimeStateStore['cancel']>[0]): Promise<void> {
    await this.updateReservations(input.reservations, input.nowMs, (store, reservations) =>
      store.cancel({ ...input, reservations }),
    );
  }

  async releaseStaleReservations(
    input: Parameters<GatewayUsageRuntimeStateStore['releaseStaleReservations']>[0],
  ): Promise<{ cancelled: number; releasedValue: number }> {
    return withLibsqlWriteTransaction(this.client, async (transaction) => {
      const keys = await listStateKeys(transaction);
      let cancelled = 0;
      let releasedValue = 0;
      for (const stateKey of keys) {
        const store = await readStore(transaction, stateKey);
        const result = await store.releaseStaleReservations(input);
        if (result.cancelled > 0) await writeStore(transaction, stateKey, store, input.nowMs);
        cancelled += result.cancelled;
        releasedValue += result.releasedValue;
      }
      return { cancelled, releasedValue: roundUsage(releasedValue) };
    });
  }

  private async updateReservations(
    reservations: readonly GatewayUsageReservation[],
    nowMs: number,
    operation: (
      store: InMemoryGatewayUsageRuntimeStateStore,
      reservations: GatewayUsageReservation[],
    ) => Promise<void>,
  ): Promise<void> {
    await withLibsqlWriteTransaction(this.client, async (transaction) => {
      for (const [stateKey, grouped] of reservationsByStateKey(reservations)) {
        const store = await readStore(transaction, stateKey);
        await operation(store, grouped);
        await writeStore(transaction, stateKey, store, nowMs);
      }
    });
  }
}

async function readStore(
  transaction: Transaction,
  stateKey: string,
): Promise<InMemoryGatewayUsageRuntimeStateStore> {
  const result = await transaction.execute({
    sql: 'SELECT payload FROM gateway_usage_state WHERE state_key = ?',
    args: [stateKey],
  });
  const raw = result.rows[0] ? String(result.rows[0].payload) : null;
  return new InMemoryGatewayUsageRuntimeStateStore(
    raw ? parseStoredSnapshot(raw) : emptySnapshot(),
  );
}

async function writeStore(
  transaction: Transaction,
  stateKey: string,
  store: InMemoryGatewayUsageRuntimeStateStore,
  nowMs: number,
): Promise<void> {
  const snapshot = store.snapshot();
  const stored: StoredGatewayUsageRuntimeStateSnapshot = {
    version: STATE_VERSION,
    windows: snapshot.windows,
    reservations: snapshot.reservations.filter((reservation) => reservation.status === 'reserved'),
  };
  await transaction.execute({
    sql: `INSERT INTO gateway_usage_state (state_key, payload, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT (state_key) DO UPDATE SET
        payload = excluded.payload,
        updated_at = excluded.updated_at`,
    args: [stateKey, JSON.stringify(stored), nowMs],
  });
}

async function listStateKeys(transaction: Transaction): Promise<string[]> {
  const result = await transaction.execute(
    'SELECT state_key FROM gateway_usage_state ORDER BY state_key',
  );
  return result.rows.map((row) => String(row.state_key));
}

function policiesByStateKey(
  policies: readonly GatewayUsagePolicy[],
): Map<string, GatewayUsagePolicy[]> {
  const out = new Map<string, GatewayUsagePolicy[]>();
  for (const policy of policies) {
    const key = gatewayUsageRuntimeStateKey({ organizationId: policy.organizationId });
    const bucket = out.get(key);
    if (bucket) bucket.push(policy);
    else out.set(key, [policy]);
  }
  return out;
}

function reservationsByStateKey(
  reservations: readonly GatewayUsageReservation[],
): Array<[string, GatewayUsageReservation[]]> {
  const out = new Map<string, GatewayUsageReservation[]>();
  for (const reservation of reservations) {
    const bucket = out.get(reservation.runtimeStateKey);
    if (bucket) bucket.push(reservation);
    else out.set(reservation.runtimeStateKey, [reservation]);
  }
  return [...out.entries()];
}

function emptySnapshot(): GatewayUsageRuntimeStateSnapshot {
  return { windows: [], reservations: [] };
}

function parseStoredSnapshot(raw: string): GatewayUsageRuntimeStateSnapshot {
  const parsed = JSON.parse(raw) as Partial<StoredGatewayUsageRuntimeStateSnapshot>;
  if (
    parsed.version !== STATE_VERSION ||
    !Array.isArray(parsed.windows) ||
    !Array.isArray(parsed.reservations)
  ) {
    throw new Error('Invalid gateway usage runtime state snapshot');
  }
  return {
    windows: parsed.windows as GatewayUsageRuntimeStateSnapshot['windows'],
    reservations: parsed.reservations as GatewayUsageRuntimeStateSnapshot['reservations'],
  };
}

function roundUsage(value: number): number {
  return Number(value.toFixed(12));
}
