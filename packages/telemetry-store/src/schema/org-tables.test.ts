import { describe, expect, it } from 'vitest';
import {
  resolveTelemetryOrgNamespace,
  telemetryOrgNamespace,
  telemetryOrgTables,
} from './org-tables.js';

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_$]*$/;

describe('telemetry organization namespace mapping', () => {
  it('returns already-legal organization ids unchanged', () => {
    expect(telemetryOrgNamespace('org_1')).toBe('org_1');
    expect(telemetryOrgNamespace('_tenant$1')).toBe('_tenant$1');
  });

  it('stably transliterates opaque ids into legal identifiers without an alias scheme', () => {
    const a = telemetryOrgNamespace(' org-cron-telemetry ');
    const b = telemetryOrgNamespace('org-cron-telemetry');
    expect(a).toBe(b);
    expect(a).toMatch(IDENTIFIER);
    expect(a).toMatch(/^org_cron_telemetry_[a-z0-9]+$/);

    const digitLeading = telemetryOrgNamespace('1tenant-a');
    expect(digitLeading).toMatch(IDENTIFIER);
    expect(digitLeading).toMatch(/^_/);

    expect(() => telemetryOrgNamespace('   ')).toThrow(/required/);
  });

  it('derives qualified table names through the shared resolver for ingest/query/retention', () => {
    const resolved = resolveTelemetryOrgNamespace('org-cron-telemetry');
    expect(resolved.normalized).toBe(true);
    expect(resolved.namespace).toMatch(IDENTIFIER);
    const tables = telemetryOrgTables(resolved.namespace);
    expect(tables.spansTable).toBe(`${resolved.namespace}.spans`);
    expect(tables.logsTable).toBe(`${resolved.namespace}.logs`);
    expect(tables.metricsTable).toBe(`${resolved.namespace}.metrics`);
    expect(tables.traceSummariesTable).toBe(`${resolved.namespace}.trace_summaries`);
  });

  it('keeps distinct raw ids on distinct stable namespaces', () => {
    expect(telemetryOrgNamespace('alpha-b')).not.toBe(telemetryOrgNamespace('alpha_b'));
  });
});
