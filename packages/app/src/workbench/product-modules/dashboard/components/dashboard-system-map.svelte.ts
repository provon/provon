import type { GatewaySystemTopology } from '@provon/gateway/settings/system-topology';
import { apiClient } from '$lib/api/browser-client';
import type { ApiClient } from '$lib/api/client';
import { getGatewaySystemTopology } from '$lib/api/gateway';
import { getTraceStats } from '$lib/api/traces';

/**
 * Live facts rendered by the system map. Each field degrades to null on its
 * own so a failed telemetry read never hides the topology itself.
 */
export interface DashboardSystemPulse {
  totalTraces: number;
  errorTraces: number;
  guardrailTraces: number;
}

export interface DashboardSystemMapData {
  topology: GatewaySystemTopology;
  pulse: DashboardSystemPulse | null;
}

export type DashboardSystemMapState =
  | { status: 'loading' }
  | { status: 'ready'; data: DashboardSystemMapData; refreshing: boolean }
  | { status: 'error'; error: string };

/**
 * One request per project for configuration and one per range for observed
 * traffic. Range changes keep the previous topology and counts on screen while
 * the new pulse loads; project changes never show another project's map.
 */
export function createDashboardSystemMap() {
  let state = $state<DashboardSystemMapState>({ status: 'loading' });
  let topologyCache: { key: string; data: GatewaySystemTopology } | null = null;
  let pulseCache: { key: string; data: DashboardSystemPulse } | null = null;
  let topologyRequest: AbortController | null = null;
  let pulseRequest: AbortController | null = null;
  let requestId = 0;

  function publish(refreshing: boolean) {
    state = topologyCache
      ? {
          status: 'ready',
          data: { topology: topologyCache.data, pulse: pulseCache?.data ?? null },
          refreshing,
        }
      : { status: 'loading' };
  }

  async function load(projectId: string, range: string, force = false): Promise<void> {
    if (!projectId) return;

    const topologyKey = projectId;
    const pulseKey = `${projectId}:${range}`;
    const topologyMatches = topologyCache?.key === topologyKey;
    const pulseBelongsToProject = pulseCache?.key.startsWith(`${projectId}:`) ?? false;
    if (!topologyMatches) topologyCache = null;
    if (!pulseBelongsToProject) pulseCache = null;

    const needsTopology = force || !topologyMatches;
    const needsPulse = force || pulseCache?.key !== pulseKey;
    if (!needsTopology && !needsPulse) return;

    const currentRequest = ++requestId;
    const client = apiClient.withProject(projectId);
    let topologyError: string | null = null;

    publish(needsTopology || needsPulse);

    const tasks: Promise<void>[] = [];

    if (needsTopology) {
      topologyRequest?.abort();
      const controller = new AbortController();
      topologyRequest = controller;
      tasks.push(
        getGatewaySystemTopology(client, controller.signal)
          .then((topology) => {
            if (currentRequest !== requestId || controller.signal.aborted) return;
            topologyCache = { key: topologyKey, data: topology };
          })
          .catch((error: unknown) => {
            if (currentRequest !== requestId || controller.signal.aborted) return;
            topologyError =
              error instanceof Error ? error.message : 'Failed to load the system map';
          }),
      );
    }

    if (needsPulse) {
      pulseRequest?.abort();
      const controller = new AbortController();
      pulseRequest = controller;
      tasks.push(
        loadPulse(client, range, controller.signal).then((pulse) => {
          if (currentRequest !== requestId || controller.signal.aborted) return;
          if (pulse) pulseCache = { key: pulseKey, data: pulse };
          else if (pulseCache?.key !== pulseKey) pulseCache = null;
        }),
      );
    }

    await Promise.all(tasks);
    if (currentRequest !== requestId) return;

    if (!topologyCache && topologyError) {
      state = { status: 'error', error: topologyError };
      return;
    }
    publish(false);
  }

  async function loadPulse(
    client: ApiClient,
    range: string,
    signal: AbortSignal,
  ): Promise<DashboardSystemPulse | null> {
    try {
      const stats = await getTraceStats(client, { range });
      if (signal.aborted) return null;
      return {
        totalTraces: stats.issue_counts.all,
        errorTraces: stats.issue_counts.errors,
        guardrailTraces: stats.issue_counts.guardrails,
      };
    } catch {
      return null;
    }
  }

  return {
    get state() {
      return state;
    },
    load,
    dispose() {
      requestId += 1;
      topologyRequest?.abort();
      pulseRequest?.abort();
      topologyRequest = null;
      pulseRequest = null;
    },
  };
}
