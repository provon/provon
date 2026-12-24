import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./BaselineRulesCheck.svelte', import.meta.url), 'utf8');

describe('BaselineRulesCheck route-owned initial loading', () => {
  it('does not read the rules document from an onMount block', () => {
    expect(source).not.toContain('onMount');
    // The initial read is owned by the route/layout load; only explicit retry refetches.
    expect(source).toContain('initialGuardrails: GuardrailsView | null');
    expect(source).toContain('async function loadGuardrails()');
  });

  it('dry-runs the saved project rules instead of sending an unsaved draft', () => {
    expect(source).toContain('dryRunGatewayGuardrails');
    expect(source).toContain('baselineCheckRequest');
    expect(source).not.toContain('guardrails: {');
  });

  it('reports verified only after every baseline check blocks', () => {
    expect(source).toContain('baselineCheckOutcome(response.results');
    expect(source).toContain(
      "BASELINE_RULES.every((definition) => next[definition.id] === 'blocked')",
    );
    expect(source).toContain('onVerifiedChange');
  });
});
