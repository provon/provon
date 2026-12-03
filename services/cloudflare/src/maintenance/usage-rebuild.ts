import { createWorkerBasinSqlExecutor } from '../telemetry/query/basin-sql-executor.js';
import { createWorkerUsageAggregateRebuilder } from '../telemetry/warehouse/usage-aggregate-rebuild.js';
import { loadWorkerConfigFromBindings } from '../config/worker-config.js';
import type { MaintenanceEnv } from '../env.js';

interface RebuildRequestBody {
  organizationId?: unknown;
  startDay?: unknown;
  endDay?: unknown;
  periodStart?: unknown;
}

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Manual, on-demand aggregate rebuild entry (no scheduled reconciliation).
 * POST /admin/usage-aggregates/rebuild with
 * `{ organizationId, startDay, endDay, periodStart }`, authenticated by the
 * worker auth secret. It recomputes daily/period accumulators for one period
 * from the raw Basin warehouse facts and overwrites the D1 rows.
 */
export async function handleUsageAggregateRebuild(
  request: Request,
  env: MaintenanceEnv,
): Promise<Response> {
  if (!isAuthorized(request, env.PROVON_AUTH_SECRET)) {
    return jsonResponse({ ok: false, error: 'unauthorized' }, 401);
  }
  let body: RebuildRequestBody;
  try {
    body = (await request.json()) as RebuildRequestBody;
  } catch {
    return jsonResponse({ ok: false, error: 'invalid_json' }, 400);
  }

  const organizationId = asString(body.organizationId);
  const startDay = asDay(body.startDay, 'startDay');
  const endDay = asDay(body.endDay, 'endDay');
  const periodStart = asEpochMs(body.periodStart);
  if (!organizationId) return jsonResponse({ ok: false, error: 'organizationId_required' }, 400);
  if (typeof startDay !== 'string') return jsonResponse({ ok: false, error: startDay }, 400);
  if (typeof endDay !== 'string') return jsonResponse({ ok: false, error: endDay }, 400);
  if (typeof periodStart !== 'number') {
    return jsonResponse({ ok: false, error: periodStart }, 400);
  }
  if (startDay > endDay) return jsonResponse({ ok: false, error: 'invalid_day_range' }, 400);

  try {
    const config = loadWorkerConfigFromBindings(env, {});
    if (!config.telemetryBackend) {
      return jsonResponse({ ok: false, error: 'telemetry_backend_unconfigured' }, 409);
    }
    const readExecutor = createWorkerBasinSqlExecutor(config.telemetryBackend);
    const rebuilder = createWorkerUsageAggregateRebuilder({
      readExecutor,
      meteringDb: env.PROVON_METERING_DB,
    });
    const result = await rebuilder.rebuild({ organizationId, startDay, endDay, periodStart });
    return jsonResponse({ ok: true, ...result });
  } catch (error) {
    console.error('[maintenance] usage aggregate rebuild failed', {
      organizationId,
      error: error instanceof Error ? error.message : String(error),
    });
    return jsonResponse({ ok: false, error: 'rebuild_failed' }, 500);
  }
}

function isAuthorized(request: Request, secret: string): boolean {
  const header = request.headers.get('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
  if (!token || !secret) return false;
  const encoder = new TextEncoder();
  const a = encoder.encode(token);
  const b = encoder.encode(secret);
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i += 1) mismatch |= a[i]! ^ b[i]!;
  return mismatch === 0;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function asDay(value: unknown, field: string): string | { error: string } {
  if (typeof value !== 'string' || !DAY_KEY.test(value)) return { error: `${field}_invalid` };
  const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) ?? [];
  if (!year || !month || !day) return { error: `${field}_invalid` };
  // Date.parse silently rolls 2026-02-30 over to March; require a round-trip.
  const normalized = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)))
    .toISOString()
    .slice(0, 10);
  if (normalized !== value) return { error: `${field}_invalid` };
  return value;
}

function asEpochMs(value: unknown): number | { error: string } {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    return { error: 'periodStart_invalid' };
  }
  return value;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
