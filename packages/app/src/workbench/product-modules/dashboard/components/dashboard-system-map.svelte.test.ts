import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GatewaySystemTopology } from '@provon/gateway/settings/system-topology';
import { createDashboardSystemMap } from './dashboard-system-map.svelte';

const mocks = vi.hoisted(() => ({
  topology: vi.fn(),
  traces: vi.fn(),
  withProject: vi.fn(() => ({})),
}));

vi.mock('$lib/api/browser-client', () => ({ apiClient: { withProject: mocks.withProject } }));
vi.mock('$lib/api/gateway', () => ({ getGatewaySystemTopology: mocks.topology }));
vi.mock('$lib/api/traces', () => ({ getTraceStats: mocks.traces }));

const topology: GatewaySystemTopology = {
  gatewayEnabled: true,
  guardrailMode: 'enforce',
  autoRouterEnabled: true,
  modelPolicyCount: 2,
  configuredProviderCount: 3,
  readyProviderCount: 3,
  traceCaptureMode: 'all',
};

beforeEach(() => {
  mocks.topology.mockReset();
  mocks.traces.mockReset();
  mocks.withProject.mockClear();
  mocks.topology.mockResolvedValue(topology);
  mocks.traces.mockResolvedValue({
    start_ms: 0,
    end_ms: 1,
    bucket_ms: 1,
    buckets: [],
    issue_counts: { all: 1200, errors: 12, guardrails: 3 },
  });
});

describe('dashboard system map requests', () => {
  it('keeps topology per project and pulse per range', async () => {
    const map = createDashboardSystemMap();
    await map.load('project_1', '24h');

    expect(map.state).toMatchObject({
      status: 'ready',
      refreshing: false,
      data: {
        topology,
        pulse: { totalTraces: 1200, errorTraces: 12, guardrailTraces: 3 },
      },
    });
    expect(mocks.topology).toHaveBeenCalledTimes(1);
    expect(mocks.traces).toHaveBeenCalledTimes(1);

    await map.load('project_1', '24h');
    expect(mocks.topology).toHaveBeenCalledTimes(1);
    expect(mocks.traces).toHaveBeenCalledTimes(1);

    await map.load('project_1', '7d');
    expect(mocks.topology).toHaveBeenCalledTimes(1);
    expect(mocks.traces).toHaveBeenCalledTimes(2);

    await map.load('project_2', '7d');
    expect(mocks.topology).toHaveBeenCalledTimes(2);
    expect(mocks.traces).toHaveBeenCalledTimes(3);
    expect(mocks.withProject).toHaveBeenLastCalledWith('project_2');
  });

  it('keeps the topology when telemetry reads fail', async () => {
    mocks.traces.mockRejectedValueOnce(new Error('Telemetry unavailable'));
    const map = createDashboardSystemMap();
    await map.load('project_1', '24h');

    expect(map.state).toMatchObject({
      status: 'ready',
      refreshing: false,
      data: { topology, pulse: null },
    });
  });

  it('retries a failed topology request without dropping a successful pulse', async () => {
    mocks.topology.mockRejectedValueOnce(new Error('Unavailable'));
    const map = createDashboardSystemMap();
    await map.load('project_1', '24h');
    expect(map.state).toEqual({ status: 'error', error: 'Unavailable' });

    await map.load('project_1', '24h');
    expect(map.state).toMatchObject({ status: 'ready', data: { topology } });
    expect(mocks.traces).toHaveBeenCalledTimes(1);
  });

  it('ignores a late response after navigating to another project', async () => {
    let resolveOld!: (value: GatewaySystemTopology) => void;
    mocks.topology
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockResolvedValue({ ...topology, gatewayEnabled: false });
    const map = createDashboardSystemMap();

    const oldLoad = map.load('project_1', '24h');
    await map.load('project_2', '24h');
    resolveOld(topology);
    await oldLoad;

    expect(map.state).toMatchObject({
      status: 'ready',
      data: { topology: { ...topology, gatewayEnabled: false } },
    });
    map.dispose();
  });
});
