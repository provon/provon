import type { TomlTable } from 'smol-toml';

const driverBindings = [
  ['api', 'PROVON_TEST_API'],
  ['otel', 'PROVON_TEST_OTLP'],
  ['gateway', 'PROVON_TEST_GATEWAY'],
  ['mcp', 'PROVON_TEST_MCP'],
  ['telemetry-pipeline', 'PROVON_TEST_TELEMETRY_PIPELINE'],
  ['diagnostics', 'PROVON_TEST_DIAGNOSTICS'],
  ['maintenance', 'PROVON_TEST_MAINTENANCE'],
  ['telemetry-warehouse', 'PROVON_TEST_TELEMETRY'],
] as const;

/** Resolve test bindings from the actual Worker configs, independent of deployment naming. */
export function createIntegrationBindings(configs: ReadonlyMap<string, TomlTable>): {
  services: TomlTable[];
  telemetryWorkerName: string;
} {
  const workerNames = new Map<string, string>();
  const owners = new Map<string, string>();
  const services = driverBindings.map(([component, binding]) => {
    const name = configs.get(component)?.name;
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new Error(`Integration Worker ${component} requires a config with a non-empty name.`);
    }
    const owner = owners.get(name);
    if (owner) {
      throw new Error(`Integration Workers ${owner} and ${component} use the same name: ${name}`);
    }
    owners.set(name, component);
    workerNames.set(component, name);
    return { binding, service: name };
  });

  return {
    services,
    // The warehouse mock replaces this component without changing inbound bindings.
    telemetryWorkerName: workerNames.get('telemetry-warehouse')!,
  };
}
