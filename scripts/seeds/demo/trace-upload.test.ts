import { describe, expect, it } from 'vitest';

import { assertDemoReleaseTarget } from './release-target.js';
import { planDemoTelemetryUpload } from './trace-upload.js';

describe('Demo telemetry projection', () => {
  it('reuses the existing Demo report generator instead of a second static trace inventory', () => {
    const plan = planDemoTelemetryUpload(1_700_000_000_000);

    expect(plan.reports).toBeGreaterThan(200);
    expect(plan.traces).toBeGreaterThan(plan.reports);
    expect(plan.spans).toBeGreaterThan(plan.traces);
    expect(plan.payloads).toBeGreaterThan(0);
    expect(plan.payloads).toBeLessThan(plan.traces);
    expect(plan.traceIdSample.length).toBeLessThanOrEqual(12);
    expect(new Set(plan.traceIdSample).size).toBe(plan.traceIdSample.length);
    expect(plan.findings.status).toBe('pending-readback');
  });

  it('keeps the Demo telemetry plan inside the Demo profile guard', () => {
    expect(() =>
      assertDemoReleaseTarget({
        profile: 'demo',
        databases: [{ name: 'provon-demo-meta', id: 'meta-id' }],
      }),
    ).not.toThrow();
    expect(() =>
      assertDemoReleaseTarget({
        profile: 'saas',
        databases: [{ name: 'provon-meta', id: 'meta-id' }],
      }),
    ).toThrow(/release profile/);
  });

  it('derives a stable semantic fixture fingerprint while ignoring generation timestamps', () => {
    const first = planDemoTelemetryUpload(1_700_000_000_000);
    const second = planDemoTelemetryUpload(1_700_086_400_000);

    expect(first.fixtureFingerprint).toHaveLength(64);
    expect(first.fixtureFingerprint).toBe(second.fixtureFingerprint);
    expect(/^[0-9a-f]{64}$/.test(first.fixtureFingerprint)).toBe(true);
  });

  it('does not expose the API secret in the generated plan', () => {
    const serialized = JSON.stringify(planDemoTelemetryUpload(1_700_000_000_000));
    expect(serialized).not.toContain('sk_provon_demo_api_key');
  });
});
