import { describe, expect, it } from 'vitest';
import {
  guardEndpoint,
  normalizeApiOrigin,
  otelOrigin,
  resolveOtelOrigin,
  traceLink,
} from './endpoints.js';

describe('endpoints', () => {
  it('normalizes origins', () => {
    expect(normalizeApiOrigin('https://api.provon.dev/')).toBe('https://api.provon.dev');
    expect(normalizeApiOrigin('http://127.0.0.1:3000/v1/')).toBe('http://127.0.0.1:3000');
    expect(normalizeApiOrigin('')).toBe('https://api.provon.dev');
  });

  it('derives the OTLP origin', () => {
    expect(otelOrigin('https://api.provon.dev')).toBe('https://otel.provon.dev/v1');
    expect(otelOrigin('http://127.0.0.1:3000')).toBe('http://127.0.0.1:3000/v1');
  });

  it('resolves an explicit OTLP origin', () => {
    expect(resolveOtelOrigin(undefined, 'https://api.provon.dev')).toBe(
      'https://otel.provon.dev/v1',
    );
    expect(resolveOtelOrigin('https://otel.example', 'https://api.provon.dev')).toBe(
      'https://otel.example/v1',
    );
    expect(resolveOtelOrigin('https://otel.example/v1/', 'https://api.provon.dev')).toBe(
      'https://otel.example/v1',
    );
  });

  it('builds the guard endpoint', () => {
    expect(guardEndpoint('https://api.provon.dev')).toBe(
      'https://api.provon.dev/v1/guardrails/evaluate',
    );
  });

  it('encodes trace links', () => {
    expect(traceLink('https://provon.dev', 'demo/team', 'trace/1')).toBe(
      'https://provon.dev/projects/demo%2Fteam/traces/trace%2F1',
    );
  });
});
