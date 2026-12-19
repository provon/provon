import { describe, expect, it } from 'vitest';
import {
  hashMemoryId,
  memoryFingerprint,
  MEMORY_RECORD_PREFIX,
  MEMORY_RULE_PREFIX,
} from './memory-ids.js';

describe('memory identities', () => {
  it('mints fixed-width prefixed deterministic ids', () => {
    const a = hashMemoryId(MEMORY_RULE_PREFIX, ['p1', 'builtin', 'workflows']);
    const b = hashMemoryId(MEMORY_RULE_PREFIX, ['p1', 'builtin', 'workflows']);
    const c = hashMemoryId(MEMORY_RULE_PREFIX, ['p2', 'builtin', 'workflows']);
    expect(a).toMatch(/^mmrl[0-9a-z]{13}$/);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(hashMemoryId(MEMORY_RECORD_PREFIX, ['p1', 'fp'])).toMatch(/^mmem[0-9a-z]{13}$/);
  });

  it('normalizes fingerprints for formatting drift and kind', () => {
    const a = memoryFingerprint('user_preference', 'Run  pnpm test\nBefore commit');
    const b = memoryFingerprint('user_preference', 'run pnpm test before commit');
    const c = memoryFingerprint('workflow', 'Run  pnpm test\nBefore commit');
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});
