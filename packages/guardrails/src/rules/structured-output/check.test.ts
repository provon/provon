import { describe, expect, it } from 'vitest';
import { prepareChecks } from './check.js';
import type { GuardrailSample } from '../../check-types.js';

const requestBody = {
  response_format: { type: 'json_schema', json_schema: { schema: { type: 'object' } } },
};
const sample: GuardrailSample = {
  direction: 'output',
  bodyText: '',
  candidate: '{}',
  content: [{ text: '{}', kind: 'text', location: { path: '/content' } }],
  endpoint: 'chat-completions',
  requestBody,
  bufferedStream: false,
};
const services = { now: Date.now, resolveContextWindow: async () => null };
describe('structured output rule', () => {
  it('fails closed for a missing runtime validator but marks dry-run dependency missing', async () => {
    const step = prepareChecks({
      posture: 'enforce',
      direction: 'output',
      rule: { id: 'provon.guard.structured-output', enabled: true, config: { action: 'block' } },
    })[0]!;
    expect(await step.check(sample, services)).toMatchObject({
      status: 'checked',
      decisions: [
        { action: 'block', evidence: { 'provon.guard.schema.reason': 'schema_unavailable' } },
      ],
    });
    expect(await step.check(sample, { ...services, dryRun: true })).toEqual({
      status: 'not_evaluated',
      reason: 'missing_validator',
    });
  });
  it('declares complete-sample audits without blocking output delivery', () => {
    const step = prepareChecks({
      posture: 'audit',
      direction: 'output',
      requestBody,
      rule: { id: 'provon.guard.structured-output', enabled: true, config: { action: 'block' } },
    })[0]!;
    expect(step.requiresCompleteOutput).toBe(true);
    expect(step.requiresBufferedOutput).toBe(false);
  });
});
