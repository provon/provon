import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./FirstRuleSetup.svelte', import.meta.url), 'utf8');

describe('FirstRuleSetup route-owned initial loading', () => {
  it('does not read the rules document from an onMount block', () => {
    expect(source).not.toContain('onMount');
    // The initial read is owned by the route/layout load; only explicit retry refetches.
    expect(source).toContain('initialGuardrails: GuardrailsView | null');
    expect(source).toContain('async function loadGuardrails()');
  });

  it('hydrates terms and configured state from the route-provided guardrails view', () => {
    expect(source).toContain('hydrateFromGuardrails(initialGuardrails)');
    expect(source).toContain('let guardrails = $state<GuardrailsView | null>(initialGuardrails);');
  });

  it('saves through the unified rules PATCH client', () => {
    expect(source).toContain('patchRule(');
    expect(source).toContain('FIRST_WORD_LIST_PLUGIN_ID');
    expect(source).not.toContain('updateGatewayGuardrails');
  });
});
