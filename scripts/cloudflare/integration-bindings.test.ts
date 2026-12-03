import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse, type TomlTable } from 'smol-toml';
import { describe, expect, it } from 'vitest';
import { repositoryRoot } from '../tooling/repository.js';
import { createIntegrationBindings } from './integration-bindings.js';
import { workerConfigTargets } from './lib/validation-targets.js';
import { materializeWorkerConfigs } from './lib/local-config.js';

const components = [
  'api',
  'otel',
  'gateway',
  'mcp',
  'telemetry-pipeline',
  'diagnostics',
  'maintenance',
  'telemetry-warehouse',
];
const bindings = [
  'PROVON_TEST_API',
  'PROVON_TEST_OTLP',
  'PROVON_TEST_GATEWAY',
  'PROVON_TEST_MCP',
  'PROVON_TEST_TELEMETRY_PIPELINE',
  'PROVON_TEST_DIAGNOSTICS',
  'PROVON_TEST_MAINTENANCE',
  'PROVON_TEST_TELEMETRY',
];

describe('createIntegrationBindings', () => {
  it.each(['provon-demo-', 'provon-', 'customer-edge-'])(
    'uses actual %s Worker names without rewriting configs',
    (prefix) => {
      const configs = new Map<string, TomlTable>(
        components.map((component) => [component, { name: `${prefix}${component}` }]),
      );
      const before = structuredClone(configs);
      const result = createIntegrationBindings(configs);
      expect(result.services).toEqual(
        components.map((component, index) => ({
          binding: bindings[index],
          service: `${prefix}${component}`,
        })),
      );
      expect(result.telemetryWorkerName).toBe(`${prefix}telemetry-warehouse`);
      expect(configs).toEqual(before);
    },
  );

  it('does not assume a common prefix or component-derived name', () => {
    const configs = new Map<string, TomlTable>(
      components.map((component, index) => [component, { name: `worker-${index}` }]),
    );
    expect(createIntegrationBindings(configs).services.map(({ service }) => service)).toEqual(
      components.map((_, index) => `worker-${index}`),
    );
    expect(createIntegrationBindings(configs).telemetryWorkerName).toBe('worker-7');
  });

  it.each([undefined, '', '   ', 42])('rejects a missing or invalid Worker name: %s', (name) => {
    const configs = new Map<string, TomlTable>(
      components.map((component) => [component, { name: component }]),
    );
    if (name === undefined) configs.delete('telemetry-warehouse');
    else configs.set('telemetry-warehouse', { name });
    expect(() => createIntegrationBindings(configs)).toThrow(
      'Integration Worker telemetry-warehouse requires a config with a non-empty name.',
    );
  });

  it('rejects duplicate Worker names before Wrangler starts', () => {
    const configs = new Map<string, TomlTable>(
      components.map((component) => [component, { name: component }]),
    );
    configs.set('otel', { name: 'api' });
    expect(() => createIntegrationBindings(configs)).toThrow(
      'Integration Workers api and otel use the same name: api',
    );
  });

  it('materializes driver and warehouse mock from checked-in Worker names', () => {
    const configs = new Map(
      workerConfigTargets.map((target) => [
        target.name,
        parse(readFileSync(resolve(repositoryRoot, target.exampleConfig), 'utf8')),
      ]),
    );
    const resolved = createIntegrationBindings(configs);
    const templates = [
      'services/cloudflare/wrangler.integration-driver.toml',
      'services/cloudflare/wrangler.integration-telemetry.toml',
    ];
    const sources = templates.map((path) => readFileSync(resolve(repositoryRoot, path), 'utf8'));
    const generated = materializeWorkerConfigs({
      repoRoot: repositoryRoot,
      configs: templates,
      tag: `bindings-test.${process.pid}`,
      transform(config, sourcePath) {
        if (sourcePath === templates[0]) config.services = resolved.services;
        else config.name = resolved.telemetryWorkerName;
      },
    });
    try {
      const driver = parse(readFileSync(generated.paths[0]!, 'utf8'));
      const warehouse = parse(readFileSync(generated.paths[1]!, 'utf8'));
      expect(driver.services).toEqual(resolved.services);
      expect(warehouse.name).toBe(configs.get('telemetry-warehouse')!.name);
      const workerNames = new Set([...configs.values()].map((config) => config.name));
      for (const service of resolved.services) expect(workerNames.has(service.service)).toBe(true);
      for (const config of configs.values()) {
        for (const service of (config.services ?? []) as TomlTable[]) {
          expect(workerNames.has(service.service)).toBe(true);
        }
        const durableObjects = config.durable_objects as TomlTable | undefined;
        for (const binding of (durableObjects?.bindings ?? []) as TomlTable[]) {
          if (binding.script_name) expect(workerNames.has(binding.script_name)).toBe(true);
        }
      }
      expect(templates.map((path) => readFileSync(resolve(repositoryRoot, path), 'utf8'))).toEqual(
        sources,
      );
    } finally {
      generated.cleanup();
    }
  });
});
