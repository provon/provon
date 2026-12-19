import { describe, expect, it } from 'vitest';
import { memoryInjectionEnabled, normalizeMemoryMode } from './memory-mode.js';
import { traceConfigElement } from './merge.js';

describe('memory integration mode', () => {
  it('normalizes unknown values to off', () => {
    expect(normalizeMemoryMode(undefined)).toBe('off');
    expect(normalizeMemoryMode('BOGUS')).toBe('off');
    expect(normalizeMemoryMode('INJECT')).toBe('inject');
    expect(normalizeMemoryMode('both')).toBe('both');
  });

  it('enables injection only for inject/both', () => {
    expect(memoryInjectionEnabled('inject')).toBe(true);
    expect(memoryInjectionEnabled('both')).toBe(true);
    expect(memoryInjectionEnabled('mcp')).toBe(false);
    expect(memoryInjectionEnabled('off')).toBe(false);
    expect(memoryInjectionEnabled(undefined)).toBe(false);
  });

  it('bakes memory_mode only for injection modes', () => {
    const base = { projectId: 'p1' };
    expect(traceConfigElement({ ...base, memoryMode: 'inject' }).memory_mode).toBe('inject');
    expect(traceConfigElement({ ...base, memoryMode: 'both' }).memory_mode).toBe('both');
    expect(traceConfigElement({ ...base, memoryMode: 'mcp' }).memory_mode).toBeUndefined();
    expect(traceConfigElement(base).memory_mode).toBeUndefined();
  });
});
