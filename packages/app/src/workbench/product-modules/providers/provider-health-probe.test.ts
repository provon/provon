import { describe, expect, it } from 'vitest';
import {
  resolveCustomHealthProbeBaseUrl,
  resolveHealthProbeBaseUrl,
} from './provider-health-probe';

describe('resolveHealthProbeBaseUrl', () => {
  it('prefers the endpoint typed into the form', () => {
    expect(
      resolveHealthProbeBaseUrl(' http://127.0.0.1:8018 ', 'https://api.liquid.ai/decisions'),
    ).toBe('http://127.0.0.1:8018');
  });

  it('falls back to the catalog default endpoint when the override is empty', () => {
    expect(resolveHealthProbeBaseUrl('', 'https://api.liquid.ai/decisions')).toBe(
      'https://api.liquid.ai/decisions',
    );
  });

  it('rejects a placeholder that is not an absolute URL', () => {
    expect(resolveHealthProbeBaseUrl('', 'Custom endpoint')).toBeNull();
    expect(resolveHealthProbeBaseUrl('   ', '')).toBeNull();
  });
});

describe('resolveCustomHealthProbeBaseUrl', () => {
  it('uses the base-url entry as the probe base and trims a trailing slash', () => {
    expect(resolveCustomHealthProbeBaseUrl('base-url', ' http://127.0.0.1:8018/ ')).toBe(
      'http://127.0.0.1:8018',
    );
    expect(resolveCustomHealthProbeBaseUrl('base-url', 'https://decision.example.com')).toBe(
      'https://decision.example.com',
    );
  });

  it('requires an explicit http(s) base in base-url mode', () => {
    expect(resolveCustomHealthProbeBaseUrl('base-url', '')).toBeNull();
    expect(resolveCustomHealthProbeBaseUrl('base-url', '   ')).toBeNull();
    expect(resolveCustomHealthProbeBaseUrl('base-url', '127.0.0.1:8018')).toBeNull();
  });

  it('maps an exact decision URL to its origin so /health is server-level', () => {
    expect(resolveCustomHealthProbeBaseUrl('exact-url', 'http://127.0.0.1:8018/v1/systemone')).toBe(
      'http://127.0.0.1:8018',
    );
    expect(resolveCustomHealthProbeBaseUrl('exact-url', 'https://api.example.com/decisions')).toBe(
      'https://api.example.com',
    );
  });

  it('rejects empty or unparsable exact URLs', () => {
    expect(resolveCustomHealthProbeBaseUrl('exact-url', '')).toBeNull();
    expect(resolveCustomHealthProbeBaseUrl('exact-url', 'not a url')).toBeNull();
  });
});
