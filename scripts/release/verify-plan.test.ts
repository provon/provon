import { describe, expect, it } from 'vitest';
import {
  decideDemoSeed,
  planVerifyProbes,
  verifyHealthPath,
  verifyIsBlocked,
  type ReleaseComponent,
} from './configuration.js';

function comp(id: string, kind: ReleaseComponent['kind'] = 'worker'): ReleaseComponent {
  return { id, kind, baseName: id };
}

const demoComponents = [
  comp('gateway'),
  comp('telemetry-warehouse'),
  comp('mcp'),
  comp('diagnostics'),
  comp('api'),
  comp('otel'),
  comp('telemetry-pipeline'),
  comp('maintenance'),
  comp('pages', 'pages'),
];
const origins = {
  gateway: 'https://gw.example.dev',
  api: 'https://api.example.dev',
  mcp: 'https://mcp.example.dev',
  otel: 'https://otel.example.dev',
  pages: 'https://app.example.dev',
};

describe('planVerifyProbes', () => {
  it('probes targets with origins and marks origin-less targets internal', () => {
    const plan = planVerifyProbes(demoComponents, origins, 'demo');
    expect(plan.probes.map((p) => p.id).sort()).toEqual(['api', 'gateway', 'mcp', 'otel', 'pages']);
    expect(plan.internal.sort()).toEqual([
      'diagnostics',
      'maintenance',
      'telemetry-pipeline',
      'telemetry-warehouse',
    ]);
    expect(plan.probes.find((p) => p.id === 'pages')!.url).toBe('https://app.example.dev');
    expect(plan.probes.find((p) => p.id === 'api')!.url).toBe('https://api.example.dev/healthz');
  });

  it('uses saas health paths under the saas profile', () => {
    expect(verifyHealthPath('api', 'worker', 'saas')).toBe('/saas/healthz');
    expect(verifyHealthPath('gateway', 'worker', 'saas')).toBe('/saas/gateway/healthz');
    expect(verifyHealthPath('api', 'worker', 'demo')).toBe('/healthz');
    expect(verifyHealthPath('telemetry-warehouse', 'worker', 'demo')).toBe('/health');
    expect(verifyHealthPath('pages', 'pages', 'demo')).toBeNull();
  });
});

describe('verifyIsBlocked', () => {
  it('blocks when all external pass but internal are unverified', () => {
    const plan = planVerifyProbes(demoComponents, origins, 'demo');
    // Every external probe returned 200 (no failed ids)...
    expect(verifyIsBlocked(plan, [])).toBe(true); // ...but 4 internal remain UNVERIFIED.
  });

  it('blocks when an external probe failed even with no internal', () => {
    const plan = planVerifyProbes([comp('api')], { api: 'https://api.x' }, 'demo');
    expect(plan.internal).toEqual([]);
    expect(verifyIsBlocked(plan, ['api'])).toBe(true);
    expect(verifyIsBlocked(plan, [])).toBe(false);
  });
});

describe('decideDemoSeed', () => {
  it('defaults to identity seed for a fresh demo onboarding', () => {
    expect(decideDemoSeed('demo', 'api', [])).toBe('identity');
  });
  it('--skip-seed skips both identity and telemetry seed', () => {
    expect(decideDemoSeed('demo', 'api', ['--skip-seed'])).toBe('skip');
    expect(decideDemoSeed('demo', 'api', ['--skip-seed', '--telemetry'])).toBe('skip');
  });
  it('keeps telemetry modes without the skip flag', () => {
    expect(decideDemoSeed('demo', 'api', ['--telemetry'])).toBe('identity-telemetry');
    expect(decideDemoSeed('demo', 'api', ['--telemetry-preview'])).toBe(
      'identity-telemetry-preview',
    );
  });
  it('never seeds outside the demo/api target', () => {
    expect(decideDemoSeed('demo', 'gateway', ['--telemetry'])).toBe('none');
    expect(decideDemoSeed('saas', 'api', [])).toBe('none');
  });
});
