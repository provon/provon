import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GUARDRAIL_EVIDENCE_CAPTURE,
  normalizeGuardrailEvidenceCapture,
} from './evidence-capture.js';

describe('normalizeGuardrailEvidenceCapture', () => {
  it('falls back to the supporting-evidence defaults when absent', () => {
    expect(normalizeGuardrailEvidenceCapture(undefined)).toEqual(
      DEFAULT_GUARDRAIL_EVIDENCE_CAPTURE,
    );
    expect(normalizeGuardrailEvidenceCapture({})).toEqual(DEFAULT_GUARDRAIL_EVIDENCE_CAPTURE);
  });

  it('defaults boolean preferences to true but honors explicit false', () => {
    expect(normalizeGuardrailEvidenceCapture({ includeFailed: false }).includeFailed).toBe(false);
    expect(
      normalizeGuardrailEvidenceCapture({ includeModelReviews: false }).includeModelReviews,
    ).toBe(false);
  });

  it('drops the retired action selection instead of carrying it forward', () => {
    expect(
      normalizeGuardrailEvidenceCapture({ actions: ['block', 'ask'], includeFailed: false }),
    ).toEqual({ includeFailed: false, includeModelReviews: true });
  });
});
