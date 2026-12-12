import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./FirstRuleSetup.svelte', import.meta.url), 'utf8');

describe('FirstRuleSetup route-owned initial loading', () => {
  it('does not read the profile from an onMount block', () => {
    expect(source).not.toContain('onMount');
    // The initial read is owned by the route/layout load; only explicit retry refetches.
    expect(source).toContain('initialProfile: GuardrailProfile | null');
    expect(source).toContain('async function loadProfile()');
  });

  it('hydrates terms and configured state from the route-provided profile', () => {
    expect(source).toContain('hydrateFromProfile(initialProfile)');
    expect(source).toContain('let profile = $state<GuardrailProfile | null>(initialProfile);');
  });
});
