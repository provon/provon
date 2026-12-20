import { describe, expect, it } from 'vitest';
import { memoryInjectionEnabled, normalizeMemoryMode } from './memory-mode.js';
import { traceConfigElement } from './merge.js';

describe('memory integration mode', () => {
  it('enables injection only for an explicit inject value', () => {
    expect(normalizeMemoryMode('inject')).toBe('inject');
    expect(normalizeMemoryMode('INJECT')).toBe('inject');
    expect(normalizeMemoryMode('  inject ')).toBe('inject');
  });

  it('maps every other value (including off and unknown strings) to off', () => {
    expect(normalizeMemoryMode(undefined)).toBe('off');
    expect(normalizeMemoryMode(null)).toBe('off');
    expect(normalizeMemoryMode('off')).toBe('off');
    expect(normalizeMemoryMode('BOGUS')).toBe('off');
  });

  it('enables injection only for inject', () => {
    expect(memoryInjectionEnabled('inject')).toBe(true);
    expect(memoryInjectionEnabled('off')).toBe(false);
    expect(memoryInjectionEnabled(undefined)).toBe(false);
  });

  it('bakes memory_mode only for injection modes', () => {
    const base = { projectId: 'p1' };
    expect(traceConfigElement({ ...base, memoryMode: 'inject' }).memory_mode).toBe('inject');
    expect(traceConfigElement({ ...base, memoryMode: 'off' }).memory_mode).toBeUndefined();
    expect(traceConfigElement(base).memory_mode).toBeUndefined();
  });
});
