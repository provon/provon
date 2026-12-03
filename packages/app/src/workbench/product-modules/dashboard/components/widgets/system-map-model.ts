import type { GatewaySystemTopology } from '@provon/gateway/settings/system-topology';
import type { DashboardSystemPulse } from '../dashboard-system-map.svelte';
import type { SystemTopologyDestination } from './system-topology-navigation';

export type SystemMapTone = 'healthy' | 'attention' | 'inactive';

export type SystemMapNodeKey =
  | 'app'
  | 'gateway'
  | 'guardrails'
  | 'routing'
  | 'providers'
  | 'capture'
  | 'mcp';

export interface SystemMapNode {
  key: SystemMapNodeKey;
  title: string;
  status: string;
  tone: SystemMapTone;
  destination?: SystemTopologyDestination;
}

export interface SystemMapModel {
  app: SystemMapNode;
  gateway: SystemMapNode;
  guardrails: SystemMapNode;
  routing: SystemMapNode;
  providers: SystemMapNode;
  capture: SystemMapNode;
  mcp: SystemMapNode;
}

const numberFormat = new Intl.NumberFormat(undefined, {
  notation: 'compact',
  maximumFractionDigits: 1,
});

export function formatSystemMapCount(value: number): string {
  return numberFormat.format(value);
}

export function buildSystemMapNodes(input: {
  topology: GatewaySystemTopology;
  pulse: DashboardSystemPulse | null;
}): SystemMapModel {
  const { topology, pulse } = input;
  const configuredProviders = topology.configuredProviderCount;
  const readyProviders = topology.readyProviderCount;
  const totalTraces = pulse?.totalTraces ?? null;
  const guardrailTraces = pulse?.guardrailTraces ?? null;

  const guardrailLabel =
    topology.guardrailMode === 'enforce'
      ? 'Enforce'
      : topology.guardrailMode === 'audit'
        ? 'Audit'
        : 'Off';

  return {
    app: {
      key: 'app',
      title: 'Your app',
      status: 'SDK / agent calls',
      tone: 'inactive',
    },
    gateway: {
      key: 'gateway',
      title: 'AI Gateway',
      status:
        configuredProviders === 0 ? 'Not set up' : topology.gatewayEnabled ? 'Enabled' : 'Paused',
      tone: configuredProviders > 0 && topology.gatewayEnabled ? 'healthy' : 'inactive',
      destination: 'providers',
    },
    guardrails: {
      key: 'guardrails',
      title: 'Guardrails',
      status:
        topology.guardrailMode !== 'off' && guardrailTraces !== null && guardrailTraces > 0
          ? `${guardrailLabel} · ${formatSystemMapCount(guardrailTraces)} flagged`
          : guardrailLabel,
      tone: topology.guardrailMode === 'off' ? 'attention' : 'healthy',
      destination: 'guardrails',
    },
    routing: {
      key: 'routing',
      title: 'Routing',
      status: topology.autoRouterEnabled
        ? 'Auto router'
        : topology.modelPolicyCount > 0
          ? `${topology.modelPolicyCount} model ${topology.modelPolicyCount === 1 ? 'rule' : 'rules'}`
          : 'Provider default',
      tone: topology.gatewayEnabled ? 'healthy' : 'inactive',
      destination: 'routing',
    },
    providers: {
      key: 'providers',
      title: 'Model providers',
      status:
        configuredProviders === 0
          ? 'Not configured'
          : `${readyProviders}/${configuredProviders} ready`,
      tone:
        configuredProviders === 0
          ? 'inactive'
          : readyProviders === configuredProviders
            ? 'healthy'
            : 'attention',
      destination: 'providers',
    },
    capture: {
      key: 'capture',
      title: 'Trace capture',
      status: captureStatus(topology, totalTraces),
      tone:
        totalTraces === null
          ? topology.gatewayEnabled && topology.traceCaptureMode !== 'off'
            ? 'healthy'
            : 'inactive'
          : totalTraces > 0
            ? 'healthy'
            : 'inactive',
      destination: 'traces',
    },
    mcp: {
      key: 'mcp',
      title: 'MCP tools',
      status: 'Federated tools',
      tone: 'inactive',
      destination: 'mcp',
    },
  };
}

function captureStatus(topology: GatewaySystemTopology, totalTraces: number | null): string {
  const modeLabel =
    topology.traceCaptureMode === 'all'
      ? 'All requests'
      : topology.traceCaptureMode === 'filtered'
        ? 'Filtered'
        : 'Off';
  if (totalTraces === null) return modeLabel;
  const count = formatSystemMapCount(totalTraces);
  if (topology.traceCaptureMode === 'off' || !topology.gatewayEnabled) {
    return totalTraces > 0 ? `Via hooks · ${count} traces` : 'Off';
  }
  return totalTraces > 0
    ? `${topology.traceCaptureMode === 'all' ? 'All' : 'Filtered'} · ${count} traces`
    : 'No traffic';
}
