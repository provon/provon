import { describe, expect, it, vi } from 'vitest';

vi.mock('cloudflare:workers', () => ({ env: {} }));
vi.mock('@cloudflare/containers', () => ({ Container: class {} }));

const { TelemetryWarehouseExecutorContainer, containerEnvVars } = await import('./container.js');

describe('TelemetryWarehouseExecutorContainer', () => {
  it('keeps a warm executor briefly so bursty appends reuse one container', () => {
    const container = new TelemetryWarehouseExecutorContainer();

    expect(container.sleepAfter).toBe('1m');
    expect(container.defaultPort).toBe(8080);
    // The executor commits to Basin Catalog over the public internet.
    expect(container.enableInternet).toBe(true);
  });
});

describe('containerEnvVars', () => {
  it('always forwards catalog credentials so the container reports its own gaps', () => {
    const vars = containerEnvVars({});

    expect(vars.PROVON_BASIN_CATALOG_URI).toBe('');
    expect(vars.PROVON_BASIN_CATALOG_WAREHOUSE).toBe('');
    expect(vars.PROVON_BASIN_CATALOG_TOKEN).toBe('');
    expect(vars.PROVON_R2_OBJECT_REGION).toBe('auto');
  });

  it('omits unset optional tuning so container defaults apply', () => {
    const vars = containerEnvVars({});

    expect(vars).not.toHaveProperty('PROVON_TELEMETRY_WAREHOUSE_APPEND_COALESCE_MS');
    expect(vars).not.toHaveProperty('PROVON_TELEMETRY_WAREHOUSE_CACHE_MAX_TABLES');
  });

  it('never forwards static R2 S3 keys so catalog-vended credentials stay authoritative', () => {
    const vars = containerEnvVars({
      PROVON_R2_OBJECT_ACCESS_KEY_ID: 'stale-key',
      PROVON_R2_OBJECT_SECRET_ACCESS_KEY: 'stale-secret',
      PROVON_R2_OBJECT_SESSION_TOKEN: 'stale-session',
    } as Parameters<typeof containerEnvVars>[0]);

    expect(vars).not.toHaveProperty('PROVON_R2_OBJECT_ACCESS_KEY_ID');
    expect(vars).not.toHaveProperty('PROVON_R2_OBJECT_SECRET_ACCESS_KEY');
    expect(vars).not.toHaveProperty('PROVON_R2_OBJECT_SESSION_TOKEN');
  });

  it('forwards set values and treats blank bindings as unset', () => {
    const vars = containerEnvVars({
      PROVON_BASIN_CATALOG_URI: ' https://catalog.example ',
      PROVON_R2_OBJECT_REGION: '   ',
      PROVON_TELEMETRY_WAREHOUSE_CACHE_MAX_TABLES: '256',
      PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_TOKEN: '  ',
    });

    expect(vars.PROVON_BASIN_CATALOG_URI).toBe('https://catalog.example');
    expect(vars.PROVON_TELEMETRY_WAREHOUSE_CACHE_MAX_TABLES).toBe('256');
    // Blank strings fall back rather than shadowing the container default.
    expect(vars.PROVON_R2_OBJECT_REGION).toBe('auto');
    expect(vars).not.toHaveProperty('PROVON_TELEMETRY_WAREHOUSE_EXECUTOR_TOKEN');
  });
});
