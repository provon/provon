import { describe, expect, it } from 'vitest';
import { prepareChecks } from './check.js';
import type { GuardrailSample } from '../../check-types.js';

const requestBody = {
  tools: [{ type: 'function', name: 'lookup', parameters: { type: 'object' } }],
};
const sample: GuardrailSample = {
  direction: 'output',
  bodyText: '',
  candidate: '',
  content: [
    { text: '{}', kind: 'tool_arguments', toolName: 'lookup', location: { path: '/arguments' } },
  ],
  endpoint: 'responses',
  requestBody,
  bufferedStream: false,
};
const services = { now: Date.now, resolveContextWindow: async () => null };
describe('tool arguments rule', () => {
  it('fails closed if the declared schema cannot be validated at runtime', async () => {
    const step = prepareChecks({
      posture: 'enforce',
      direction: 'output',
      rule: { id: 'provon.guard.tool-arguments', enabled: true, config: { action: 'block' } },
    })[0]!;
    expect(await step.check(sample, services)).toMatchObject({
      status: 'checked',
      decisions: [{ action: 'block', category: 'invalid_tool_arguments' }],
    });
    expect(await step.check(sample, { ...services, dryRun: true })).toEqual({
      status: 'not_evaluated',
      reason: 'missing_validator',
    });
  });
  it('does not force buffering when no tool schema is declared', async () => {
    const step = prepareChecks({
      posture: 'enforce',
      direction: 'output',
      requestBody: {},
      rule: { id: 'provon.guard.tool-arguments', enabled: true, config: { action: 'block' } },
    })[0]!;
    expect(step.requiresBufferedOutput).toBe(false);
    expect(await step.check({ ...sample, requestBody: {} }, services)).toEqual({
      status: 'not_evaluated',
      reason: 'missing_schema',
    });
  });
});
