import { describe, expect, it } from 'vitest';
import { RedactionTokens } from '@provon/guardrails/sensitive/redaction-tokens';
import {
  GUARDRAIL_MODIFIED_HEADER,
  GUARDRAIL_REDACTION_COUNT_HEADER,
  guardrailModificationHeaders,
} from './modification-headers.js';
import type { GuardrailDecision } from '@provon/guardrails/types';

describe('guardrailModificationHeaders', () => {
  it('returns null when nothing was rewritten', () => {
    expect(
      guardrailModificationHeaders({
        decisions: [{ pluginId: 'provon.guard.pii', action: 'audit', direction: 'output' }],
      }),
    ).toBeNull();
    expect(guardrailModificationHeaders({ decisions: [] })).toBeNull();
  });

  it('signals vault redactions including stream rewrites that carry no decision', () => {
    const vault = new RedactionTokens();
    vault.assign({ category: 'email', value: 'ada@example.com' }, 'output');
    vault.assign({ category: 'email', value: 'grace@example.com' }, 'output');
    // Repeated values reuse one token and must not inflate the distinct count.
    vault.assign({ category: 'email', value: 'ada@example.com' }, 'output');

    const headers = guardrailModificationHeaders({ decisions: [], vault });

    expect(headers).toEqual({
      [GUARDRAIL_MODIFIED_HEADER]: 'true',
      [GUARDRAIL_REDACTION_COUNT_HEADER]: '2',
    });
  });

  it('signals transform rewrites without redaction tokens, such as token truncation', () => {
    const decisions: GuardrailDecision[] = [
      {
        pluginId: 'provon.guard.max-completion-tokens',
        action: 'transform',
        direction: 'input',
        metric: 'max_tokens',
        value: 16_384,
        limit: 8_192,
      },
    ];

    const headers = guardrailModificationHeaders({ decisions });

    expect(headers).toEqual({ [GUARDRAIL_MODIFIED_HEADER]: 'true' });
  });

  it('stays silent on a blocked exchange even when input redaction already happened', () => {
    const vault = new RedactionTokens();
    vault.assign({ category: 'email', value: 'ada@example.com' }, 'input');
    const decisions: GuardrailDecision[] = [
      { pluginId: 'provon.guard.pii', action: 'transform', direction: 'input' },
      { pluginId: 'provon.guard.tool-call-denylist', action: 'block', direction: 'input' },
    ];

    expect(guardrailModificationHeaders({ decisions, vault })).toBeNull();
  });
});
