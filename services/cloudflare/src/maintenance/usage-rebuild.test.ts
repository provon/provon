import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  rebuild: vi.fn(async () => ({ dailyRows: 2, periodRows: 2 })),
  createWorkerUsageAggregateRebuilder: vi.fn(() => ({ rebuild: mocks.rebuild })),
  createWorkerBasinSqlExecutor: vi.fn(() => ({ kind: 'basin' })),
}));

vi.mock('../telemetry/warehouse/usage-aggregate-rebuild.js', () => ({
  createWorkerUsageAggregateRebuilder: (...args: unknown[]) =>
    mocks.createWorkerUsageAggregateRebuilder(...args),
}));
vi.mock('../telemetry/query/basin-sql-executor.js', () => ({
  createWorkerBasinSqlExecutor: (...args: unknown[]) => mocks.createWorkerBasinSqlExecutor(...args),
}));
vi.mock('../config/worker-config.js', () => ({
  loadWorkerConfigFromBindings: () => ({ telemetryBackend: { kind: 'cloudflare-basin-sql' } }),
}));

const { handleUsageAggregateRebuild } = await import('./usage-rebuild.js');

const env = {
  PROVON_AUTH_SECRET: 'secret',
  PROVON_METERING_DB: { name: 'metering' },
} as unknown as Parameters<typeof handleUsageAggregateRebuild>[1];

function post(body: unknown, token?: string): Request {
  return new Request('https://maintenance.test/admin/usage-aggregates/rebuild', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

const validBody = {
  organizationId: 'org_1',
  startDay: '2026-01-01',
  endDay: '2026-01-31',
  periodStart: Date.UTC(2026, 0, 1),
};

describe('handleUsageAggregateRebuild', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createWorkerUsageAggregateRebuilder.mockReturnValue({ rebuild: mocks.rebuild });
  });

  it('rejects requests without the worker auth secret', async () => {
    const response = await handleUsageAggregateRebuild(post(validBody), env);
    expect(response.status).toBe(401);
    expect(mocks.rebuild).not.toHaveBeenCalled();
  });

  it('rejects a malformed day range or anchor', async () => {
    const bad = await handleUsageAggregateRebuild(
      post({ ...validBody, endDay: '2026-02-30' }, 'secret'),
      env,
    );
    expect(bad.status).toBe(400);

    const reversed = await handleUsageAggregateRebuild(
      post({ ...validBody, startDay: '2026-02-01', endDay: '2026-01-01' }, 'secret'),
      env,
    );
    expect(reversed.status).toBe(400);
    expect(mocks.rebuild).not.toHaveBeenCalled();
  });

  it('rebuilds one period and returns the overwritten row counts', async () => {
    const response = await handleUsageAggregateRebuild(post(validBody, 'secret'), env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, dailyRows: 2, periodRows: 2 });
    expect(mocks.createWorkerUsageAggregateRebuilder).toHaveBeenCalledWith(
      expect.objectContaining({ meteringDb: env.PROVON_METERING_DB }),
    );
    expect(mocks.rebuild).toHaveBeenCalledWith({
      organizationId: 'org_1',
      startDay: '2026-01-01',
      endDay: '2026-01-31',
      periodStart: Date.UTC(2026, 0, 1),
    });
  });
});
