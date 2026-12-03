import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TelemetryDbConfig } from '@provon/telemetry-store/config';
import {
  cacheProjectOrganizationResolutions,
  createTenantAwareObservabilityServices,
  resolveTenantTelemetryDbConfig,
  type ProjectOrganizationResolver,
  type ManagedObservabilityServices,
} from './tenant-telemetry.js';

describe('tenant-aware observability services', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('does not permanently cache failed tenant initialization', async () => {
    const factory = vi
      .fn((_: TelemetryDbConfig): ManagedObservabilityServices => fakeDeps({ spanCount: 1 }))
      .mockImplementationOnce(() => {
        throw new Error('temporary telemetry init failure');
      })
      .mockImplementationOnce(() => fakeDeps({ spanCount: 7 }));
    const observability = createTenantAwareObservabilityServices(
      baseConfig(),
      projectOrganizations(),
      factory,
    );

    await expect(observability.traceStore.countSpans(ctx('org_1'))).rejects.toThrow(
      'temporary telemetry init failure',
    );
    await expect(observability.traceStore.countSpans(ctx('org_1'))).resolves.toBe(7);

    expect(factory).toHaveBeenCalledTimes(2);
  });

  it('routes telemetry usage queries through organization tenant services', async () => {
    const configs: TelemetryDbConfig[] = [];
    const factory = vi.fn((duckdb: TelemetryDbConfig): ManagedObservabilityServices => {
      configs.push(duckdb);
      return fakeDeps({ usageEvents: configs.length });
    });
    const observability = createTenantAwareObservabilityServices(
      baseConfig(),
      projectOrganizations(),
      factory,
    );

    await expect(
      observability.telemetryUsageQueryService.getTelemetryUsage({
        organizationId: 'Org One',
        projectIds: ['project_1'],
        start: new Date(0),
        end: new Date(1),
      }),
    ).resolves.toMatchObject({ dataEvents: 1 });

    expect(configs[0]?.localPath).toBe(
      'telemetry_5q36dhcfwq5xmqc3p5wkkngn35eafjwwzwejd2pdmvohsdnicrfq.duckdb',
    );
  });

  it('routes batched trace payload reads through organization tenant services', async () => {
    const listTraceSpansForTraceIds = vi.fn(async () => []);
    const observability = createTenantAwareObservabilityServices(
      baseConfig(),
      projectOrganizations(),
      () => fakeDeps({ listTraceSpansForTraceIds }),
    );

    await observability.traceStore.listTraceSpansForTraceIds(ctx('org_1'), ['trace_1', 'trace_2']);

    expect(listTraceSpansForTraceIds).toHaveBeenCalledWith(
      ctx('org_1'),
      ['trace_1', 'trace_2'],
      undefined,
    );
  });

  it('derives stable collision-resistant storage ids for normalized organization id variants', async () => {
    const [dashed, underscored] = await Promise.all([
      resolveTenantTelemetryDbConfig(baseConfig(), 'org-a'),
      resolveTenantTelemetryDbConfig(baseConfig(), 'org_a'),
    ]);
    if (dashed.kind !== 'duckdb' || underscored.kind !== 'duckdb') {
      throw new Error('expected DuckDB tenant configs');
    }

    expect(dashed.localPath).toBe(
      'telemetry_kj5eyct6sq6kos6mbov2thkvsignwbazs4cw4vog6m5efwdjcdkq.duckdb',
    );
    expect(underscored.localPath).toBe(
      'telemetry_m4nyaqgutwydpoeldhejluiffg6b2rubkjnk5tjixbmxxisexc3a.duckdb',
    );
    expect(dashed.localPath).not.toBe(underscored.localPath);
  });

  it('evicts least-recently-used idle tenants and disposes their resources', async () => {
    let now = 1;
    const disposers: Array<ReturnType<typeof vi.fn>> = [];
    const factory = vi.fn(() => {
      const dispose = vi.fn(async () => undefined);
      disposers.push(dispose);
      return fakeDeps({ spanCount: disposers.length, dispose });
    });
    const observability = createTenantAwareObservabilityServices(
      baseConfig(),
      projectOrganizations(),
      factory,
      {
        maxCachedOrganizations: 2,
        idleTtlMs: 60_000,
        now: () => now,
      },
    );

    await expect(observability.traceStore.countSpans(ctx('org_1'))).resolves.toBe(1);
    now += 1;
    await expect(observability.traceStore.countSpans(ctx('org_2'))).resolves.toBe(2);
    now += 1;
    await expect(observability.traceStore.countSpans(ctx('org_1'))).resolves.toBe(1);
    now += 1;
    await expect(observability.traceStore.countSpans(ctx('org_3'))).resolves.toBe(3);
    await Promise.resolve();

    expect(disposers[0]).not.toHaveBeenCalled();
    expect(disposers[1]).toHaveBeenCalledOnce();
    expect(disposers[2]).not.toHaveBeenCalled();
  });

  it('does not dispose an active tenant while enforcing the cache limit', async () => {
    // This test asserts cache-eviction behavior under concurrent tenant
    // initialization, which is timing sensitive. The real SHA-256 storage id
    // uses native WebCrypto whose promise delivery is nondeterministic inside
    // vitest's default forks pool (concurrent digests occasionally stall the
    // init chain); substitute a deterministic microtask digest here. The real
    // hash derivation and its vectors are covered by the storage-id test
    // above.
    const digestSpy = vi.spyOn(crypto.subtle, 'digest').mockImplementation(fakeStorageIdDigest);
    try {
      let releaseFirst: (() => void) | undefined;
      const firstDispose = vi.fn(async () => undefined);
      const secondDispose = vi.fn(async () => undefined);
      // Tenant initialization is concurrent and its completion order is not
      // guaranteed because the storage-id digest is async. Key the factory on
      // the tenant config rather than call order: keying on call order races
      // digest completion and can hand one tenant the other's services.
      const [firstConfig, secondConfig] = await Promise.all([
        resolveTenantTelemetryDbConfig(baseConfig(), 'org_1'),
        resolveTenantTelemetryDbConfig(baseConfig(), 'org_2'),
      ]);
      const factory = vi.fn((tenantConfig: TelemetryDbConfig) => {
        if (tenantConfig.localPath === firstConfig.localPath) {
          return fakeDeps({
            spanCount: () =>
              new Promise<number>((resolve) => {
                releaseFirst = () => resolve(1);
              }),
            dispose: firstDispose,
          });
        }
        if (tenantConfig.localPath === secondConfig.localPath) {
          return fakeDeps({ spanCount: 2, dispose: secondDispose });
        }
        throw new Error(`unexpected tenant config ${tenantConfig.localPath}`);
      });
      const observability = createTenantAwareObservabilityServices(
        baseConfig(),
        projectOrganizations(),
        factory,
        {
          maxCachedOrganizations: 1,
          idleTtlMs: 60_000,
        },
      );

      const first = observability.traceStore.countSpans(ctx('org_1'));
      await expect(observability.traceStore.countSpans(ctx('org_2'))).resolves.toBe(2);
      await Promise.resolve();

      expect(firstDispose).not.toHaveBeenCalled();
      expect(secondDispose).toHaveBeenCalledOnce();

      releaseFirst?.();
      await expect(first).resolves.toBe(1);
    } finally {
      digestSpy.mockRestore();
    }
  });
});

describe('cacheProjectOrganizationResolutions', () => {
  it('resolves each project at most once across repeated calls', async () => {
    const resolveOrganizationId = vi
      .fn<(projectId: string) => Promise<string>>()
      .mockResolvedValue('org_1');
    const resolver = cacheProjectOrganizationResolutions({ resolveOrganizationId });

    await expect(resolver.resolveOrganizationId('project_1')).resolves.toBe('org_1');
    await expect(resolver.resolveOrganizationId('project_1')).resolves.toBe('org_1');
    await expect(resolver.resolveOrganizationId('project_1')).resolves.toBe('org_1');

    expect(resolveOrganizationId).toHaveBeenCalledTimes(1);
    expect(resolveOrganizationId).toHaveBeenCalledWith('project_1');
  });

  it('shares one in-flight lookup between concurrent callers', async () => {
    let release: ((organizationId: string) => void) | undefined;
    const pending = new Promise<string>((resolve) => {
      release = resolve;
    });
    const resolveOrganizationId = vi.fn<(projectId: string) => Promise<string>>(() => pending);
    const resolver = cacheProjectOrganizationResolutions({ resolveOrganizationId });

    const calls = [
      resolver.resolveOrganizationId('project_1'),
      resolver.resolveOrganizationId('project_1'),
      resolver.resolveOrganizationId('project_1'),
    ];
    expect(resolveOrganizationId).toHaveBeenCalledTimes(1);

    release?.('org_1');
    await expect(Promise.all(calls)).resolves.toEqual(['org_1', 'org_1', 'org_1']);
    expect(resolveOrganizationId).toHaveBeenCalledTimes(1);
  });

  it('caches distinct projects independently', async () => {
    const resolveOrganizationId = vi
      .fn<(projectId: string) => Promise<string>>()
      .mockImplementation(async (projectId) => `${projectId}:org`);
    const resolver = cacheProjectOrganizationResolutions({ resolveOrganizationId });

    await expect(resolver.resolveOrganizationId('project_1')).resolves.toBe('project_1:org');
    await expect(resolver.resolveOrganizationId('project_2')).resolves.toBe('project_2:org');
    await expect(resolver.resolveOrganizationId('project_2')).resolves.toBe('project_2:org');

    expect(resolveOrganizationId).toHaveBeenCalledTimes(2);
  });

  it('evicts a rejected lookup so the next call retries the underlying resolver', async () => {
    const resolveOrganizationId = vi
      .fn<(projectId: string) => Promise<string>>()
      .mockRejectedValueOnce(new Error('transient D1 failure'))
      .mockResolvedValueOnce('org_1');
    const resolver = cacheProjectOrganizationResolutions({ resolveOrganizationId });

    await expect(resolver.resolveOrganizationId('project_1')).rejects.toThrow(
      'transient D1 failure',
    );
    await expect(resolver.resolveOrganizationId('project_1')).resolves.toBe('org_1');
    expect(resolveOrganizationId).toHaveBeenCalledTimes(2);
  });

  it('returns the same wrapper when wrapping an already-cached resolver', () => {
    const inner: ProjectOrganizationResolver = {
      resolveOrganizationId: async () => 'org_1',
    };
    const first = cacheProjectOrganizationResolutions(inner);
    const second = cacheProjectOrganizationResolutions(first);

    expect(second).toBe(first);
  });
});

function baseConfig(): TelemetryDbConfig {
  return {
    kind: 'duckdb',
    localPath: 'telemetry.duckdb',
    tenantIsolation: { mode: 'organization' },
    spansTable: 'spans',
    logsTable: 'logs',
    metricsTable: 'metrics',
  };
}

function ctx(organizationId: string): string {
  return `project_${organizationId}`;
}

// Deterministic, microtask-only stand-in for crypto.subtle.digest that yields a
// stable, distinct 32-byte value per input, so concurrent tenant initialization
// does not depend on native WebCrypto thread-pool scheduling.
function fakeStorageIdDigest(
  _algorithm: AlgorithmIdentifier,
  data: BufferSource,
): Promise<ArrayBuffer> {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBuffer);
  const digest = new Uint8Array(32);
  for (let i = 0; i < bytes.length; i += 1) {
    digest[i % 32] = (digest[i % 32]! + bytes[i]!) & 0xff;
  }
  digest[31] = bytes.length & 0xff;
  return Promise.resolve(digest.buffer.slice(0) as ArrayBuffer);
}

function projectOrganizations() {
  return {
    async resolveOrganizationId(projectId: string): Promise<string> {
      return projectId.replace(/^project_/, '');
    },
  };
}

function fakeDeps(
  opts: {
    spanCount?: number | (() => Promise<number>);
    listTraceSpansForTraceIds?: ManagedObservabilityServices['traceStore']['listTraceSpansForTraceIds'];
    usageEvents?: number;
    dispose?: () => void | Promise<void>;
  } = {},
): ManagedObservabilityServices {
  const countSpans =
    typeof opts.spanCount === 'function' ? opts.spanCount : async () => opts.spanCount ?? 0;
  return {
    traceStore: {
      countSpans,
      listTraceSpansForTraceIds: opts.listTraceSpansForTraceIds,
    } as unknown as ManagedObservabilityServices['traceStore'],
    logStore: {} as ManagedObservabilityServices['logStore'],
    metricStore: {} as ManagedObservabilityServices['metricStore'],
    summaryQueryService: {
      flush: vi.fn(async () => undefined),
    } as unknown as ManagedObservabilityServices['summaryQueryService'],
    dashboardQueryService: {} as ManagedObservabilityServices['dashboardQueryService'],
    conversationEvidenceQueryService:
      {} as ManagedObservabilityServices['conversationEvidenceQueryService'],
    telemetryUsageQueryService: {
      getTelemetryUsage: vi.fn(async (input) => ({
        periodStart: input.start.getTime(),
        periodEnd: input.end.getTime(),
        spans: opts.usageEvents ?? 0,
        logs: 0,
        metrics: 0,
        dataEvents: opts.usageEvents ?? 0,
      })),
    },
    ...(opts.dispose ? { dispose: opts.dispose } : {}),
  };
}
