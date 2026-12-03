import { describe, it, expect } from 'vitest';
import { guardrailBlockResponse } from './block-response.js';
import type { GuardrailDecision } from '@provon/guardrails/types';
describe('guardrailBlockResponse', () => {
  const blockingDecision: GuardrailDecision = {
    pluginId: 'provon.guard.secret-leak',
    action: 'block',
    direction: 'output',
    category: 'openai_api_key',
    metric: 'secret_match_count',
    value: 2,
    limit: 0,
    evidence: {
      'provon.guard.match.count': 2,
      'provon.guard.value_hash': 'sha256:abc',
    },
    replacementBodyText: '{"redacted":"<OPENAI_API_KEY_1>"}',
  };

  it('projects every exchange decision into bounded details without leaking content', async () => {
    const auditDecision: GuardrailDecision = {
      pluginId: 'provon.guard.pii',
      action: 'audit',
      wouldAction: 'block',
      direction: 'input',
      category: 'email',
      metric: 'pii_match_count',
      value: 1,
      limit: 0,
    };
    const response = guardrailBlockResponse({
      decision: blockingDecision,
      decisions: [auditDecision, blockingDecision],
      requestId: 'req_1',
    });

    expect(response.status).toBe(409);
    expect(response.headers.get('x-provon-guard-triggered')).toBe('true');
    expect(response.headers.get('x-provon-guard-plugin-id')).toBe('provon.guard.secret-leak');
    const body = await response.json();
    expect(body.error.details).toMatchObject({
      pluginId: 'provon.guard.secret-leak',
      action: 'block',
      direction: 'output',
      category: 'openai_api_key',
    });
    expect(body.error.details.decisions).toEqual([
      expect.objectContaining({
        pluginId: 'provon.guard.pii',
        action: 'audit',
        wouldAction: 'block',
        metric: 'pii_match_count',
        value: 1,
        limit: 0,
      }),
      expect.objectContaining({
        pluginId: 'provon.guard.secret-leak',
        action: 'block',
        metric: 'secret_match_count',
        value: 2,
      }),
    ]);
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('replacementBodyText');
    expect(serialized).not.toMatch(
      /<(?:EMAIL_ADDRESS|CREDIT_CARD|US_SSN|IP_ADDRESS|OPENAI_API_KEY|AWS_ACCESS_KEY|JWT|PRIVATE_KEY)_/,
    );
    expect(serialized).not.toContain('value_hash');
  });

  it('surfaces fixed semantic reason codes while ignoring other evidence', async () => {
    const decision: GuardrailDecision = {
      pluginId: 'provon.guard.semantic',
      action: 'block',
      direction: 'output',
      evidence: {
        'provon.guard.semantic.reason': 'semantic_flagged',
        'provon.guard.semantic.bytes': 1024,
      },
    };
    const response = guardrailBlockResponse({ decision, requestId: 'req_2' });
    const body = await response.json();
    expect(body.error.details.decisions).toEqual([
      {
        pluginId: 'provon.guard.semantic',
        action: 'block',
        direction: 'output',
        reason: 'semantic_flagged',
      },
    ]);
  });

  it('defaults to the single blocking decision and caps the detail list', async () => {
    const single = guardrailBlockResponse({
      decision: blockingDecision,
      requestId: 'req_3',
    });
    const singleBody = await single.json();
    expect(singleBody.error.details.decisions).toHaveLength(1);

    const many: GuardrailDecision[] = Array.from({ length: 25 }, (_, index) => ({
      pluginId: 'provon.guard.pii',
      action: 'audit',
      direction: 'input',
      metric: 'pii_match_count',
      value: index,
      limit: 0,
    }));
    const capped = guardrailBlockResponse({
      decision: many[0]!,
      decisions: many,
      requestId: 'req_4',
    });
    const cappedBody = await capped.json();
    expect(cappedBody.error.details.decisions).toHaveLength(20);
  });
});
