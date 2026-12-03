import { describe, expect, it } from 'vitest';
import type { GatewaySystemTopology } from '@provon/gateway/settings/system-topology';
import type { DashboardSystemPulse } from '../dashboard-system-map.svelte';
import { buildSystemMapNodes, formatSystemMapCount } from './system-map-model';

const topology: GatewaySystemTopology = {
  gatewayEnabled: true,
  guardrailMode: 'enforce',
  autoRouterEnabled: true,
  modelPolicyCount: 2,
  configuredProviderCount: 3,
  readyProviderCount: 3,
  traceCaptureMode: 'all',
};

const pulse: DashboardSystemPulse = {
  totalTraces: 1200,
  errorTraces: 12,
  guardrailTraces: 3,
};

describe('system map model', () => {
  it('keeps the original node set and adds live status text', () => {
    const model = buildSystemMapNodes({ topology, pulse });
    expect(Object.keys(model)).toEqual([
      'app',
      'gateway',
      'guardrails',
      'routing',
      'providers',
      'capture',
      'mcp',
    ]);
    expect(model.app).toMatchObject({ title: 'Your app', status: 'SDK / agent calls' });
    expect(model.gateway).toMatchObject({ title: 'AI Gateway', status: 'Enabled' });
    expect(model.guardrails).toMatchObject({
      title: 'Guardrails',
      status: `Enforce · ${formatSystemMapCount(3)} flagged`,
      tone: 'healthy',
    });
    expect(model.routing).toMatchObject({ status: 'Auto router' });
    expect(model.providers).toMatchObject({ status: '3/3 ready', tone: 'healthy' });
    expect(model.capture).toMatchObject({
      status: `All · ${formatSystemMapCount(1200)} traces`,
      tone: 'healthy',
    });
    expect(model.mcp).toMatchObject({ status: 'Federated tools', destination: 'mcp' });
  });

  it('flags guardrails off and unhealthy providers', () => {
    const model = buildSystemMapNodes({
      topology: {
        ...topology,
        gatewayEnabled: false,
        guardrailMode: 'off',
        configuredProviderCount: 3,
        readyProviderCount: 0,
      },
      pulse,
    });
    expect(model.guardrails).toMatchObject({ status: 'Off', tone: 'attention' });
    expect(model.gateway).toMatchObject({ status: 'Paused', tone: 'inactive' });
    expect(model.providers).toMatchObject({ status: '0/3 ready', tone: 'attention' });
    expect(model.routing).toMatchObject({ tone: 'inactive' });
  });

  it('infers hook delivery when traces arrive without gateway capture', () => {
    const model = buildSystemMapNodes({
      topology: { ...topology, gatewayEnabled: false, traceCaptureMode: 'off' },
      pulse,
    });
    expect(model.capture).toMatchObject({
      status: `Via hooks · ${formatSystemMapCount(1200)} traces`,
      tone: 'healthy',
    });
  });

  it('keeps configuration labels until live telemetry arrives', () => {
    const model = buildSystemMapNodes({
      topology: { ...topology, configuredProviderCount: 0, readyProviderCount: 0 },
      pulse: null,
    });
    expect(model.gateway).toMatchObject({ status: 'Not set up', tone: 'inactive' });
    expect(model.providers).toMatchObject({ status: 'Not configured', tone: 'inactive' });
    expect(model.guardrails).toMatchObject({ status: 'Enforce' });
    expect(model.capture).toMatchObject({ status: 'All requests' });
  });
});
