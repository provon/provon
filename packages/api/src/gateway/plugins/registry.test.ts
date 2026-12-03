import { describe, expect, it } from 'vitest';
import type { GatewayServiceRequestInput } from '../proxy/service-routes.js';
import { GatewayAttemptExecutor } from '@provon/gateway/attempt/executor';
import { createDefaultGatewayPlugins, createConfiguredGatewayPlugins } from './registry.js';

function pluginInput(
  plugins: GatewayServiceRequestInput['opts']['plugins'] = [],
): GatewayServiceRequestInput {
  return {
    opts: { upstreamResolver: () => null, plugins },
    authResolver: {
      resolve: async () => ({
        organizationId: 'orgtest',
        projectId: 'protest',
        actor: { type: 'system' },
      }),
    },
    executor: new GatewayAttemptExecutor(),
    now: () => 1000,
    generateRequestId: () => 'req-plugin',
    maxBodyBytes: 1024,
    maxJsonBodyBytes: 512,
    maxResponseCaptureBytes: 1024,
    gatewayRequestTimeoutMs: 60000,
    previewBytes: 256,
    runBackgroundTask: () => undefined,
    path: '/chat/completions',
    request: new Request('https://gateway.test/chat/completions'),
  };
}

describe('createDefaultGatewayPlugins', () => {
  it('keeps cached plans request-independent and gives later config precedence', () => {
    const configs = [
      { id: 'provon.availability', enabled: true, priority: 10 },
      { id: 'provon.availability', enabled: true, priority: 25 },
    ];
    const first = createConfiguredGatewayPlugins(pluginInput(), configs);
    const second = createConfiguredGatewayPlugins(
      pluginInput(),
      configs.map((config) => ({ ...config })),
    );
    expect(first.map((plugin) => plugin.id)).toEqual(second.map((plugin) => plugin.id));
    expect(first.find((plugin) => plugin.id === 'provon.availability')?.priority).toBe(25);
    expect(first[0]).not.toBe(second[0]);
  });

  it('retains the no-op model-credit-reservation plugin when reservation dependencies are absent', () => {
    const plugin = createDefaultGatewayPlugins(pluginInput()).find(
      (plugin) => plugin.id === 'provon.model-credit-reservation',
    );
    expect(plugin?.phases).toEqual({});
  });
  it('returns the built-in plugin chain in registry order', () => {
    expect(createDefaultGatewayPlugins(pluginInput()).map((plugin) => plugin.id)).toEqual([
      'provon.availability',
      'provon.usage-limits',
      'provon.observability-config',
      'provon.guard.input',
      'provon.guard.output',
      'provon.guard.admission',
      'provon.response-transform',
      'provon.settlement-telemetry',
      'provon.usage-capture',
      'provon.model-capability-admission',
      'provon.model-credit-reservation',
    ]);
  });

  it('supports disabling built-in plugins and overriding priority', () => {
    const plugins = createDefaultGatewayPlugins(
      pluginInput([
        { id: 'provon.usage-limits', enabled: false },
        { id: 'provon.availability', enabled: true, priority: 42 },
      ]),
    );

    expect(plugins.map((plugin) => plugin.id)).not.toContain('provon.usage-limits');
    expect(plugins.find((plugin) => plugin.id === 'provon.availability')?.priority).toBe(42);
  });

  it('creates one input integration regardless of configured rule kinds', () => {
    const configs = [
      { id: 'provon.guard.pii', enabled: true, config: { action: 'block' } },
      { id: 'provon.guard.semantic', enabled: true, config: { policies: [] } },
      { id: 'provon.guard.injection', enabled: true, config: { action: 'audit' } },
      { id: 'provon.guard.content-safety', enabled: true, config: { action: 'block' } },
    ];
    const plugins = createDefaultGatewayPlugins(pluginInput(configs));
    expect(plugins.filter((plugin) => plugin.id === 'provon.guard.input')).toHaveLength(1);
    expect(plugins.map((plugin) => plugin.id)).not.toContain('provon.guard.semantic');
    expect(plugins.map((plugin) => plugin.id)).not.toContain('provon.guard.injection');
    expect(plugins.map((plugin) => plugin.id)).not.toContain('provon.guard.content-safety');
  });
});
