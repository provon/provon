import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GUARDRAIL_EVIDENCE_CAPTURE,
  guardrailEvidenceCaptureMatches,
  normalizeGuardrailEvidenceCapture,
} from './evidence-capture.js';
import type { GuardrailDecision } from './types.js';

function decision(action: GuardrailDecision['action']): GuardrailDecision {
  return { pluginId: 'p', action, direction: 'input' };
}

describe('normalizeGuardrailEvidenceCapture', () => {
  it('falls back to block+audit defaults when actions are absent', () => {
    expect(normalizeGuardrailEvidenceCapture(undefined)).toEqual(
      DEFAULT_GUARDRAIL_EVIDENCE_CAPTURE,
    );
    expect(normalizeGuardrailEvidenceCapture({})).toEqual(DEFAULT_GUARDRAIL_EVIDENCE_CAPTURE);
  });

  it('preserves an explicit empty action set (everything turned off)', () => {
    const cfg = normalizeGuardrailEvidenceCapture({ actions: [] });
    expect(cfg.actions).toEqual([]);
  });

  it('filters unknown actions, de-duplicates and canonicalizes order', () => {
    const cfg = normalizeGuardrailEvidenceCapture({
      actions: ['transform', 'block', 'block', 'nope', 'ask'],
    });
    expect(cfg.actions).toEqual(['block', 'ask', 'transform']);
  });

  it('defaults boolean preferences to true but honors explicit false', () => {
    expect(normalizeGuardrailEvidenceCapture({ includeFailed: false }).includeFailed).toBe(false);
    expect(
      normalizeGuardrailEvidenceCapture({ includeModelReviews: false }).includeModelReviews,
    ).toBe(false);
  });
});

describe('guardrailEvidenceCaptureMatches', () => {
  it('matches a request when any decision action is selected', () => {
    const cfg = normalizeGuardrailEvidenceCapture({ actions: ['ask', 'block'] });
    expect(guardrailEvidenceCaptureMatches([decision('ask')], cfg)).toBe(true);
    expect(guardrailEvidenceCaptureMatches([decision('block')], cfg)).toBe(true);
    expect(guardrailEvidenceCaptureMatches([decision('audit'), decision('block')], cfg)).toBe(true);
  });

  it('does not match actions outside the selected set', () => {
    const cfg = normalizeGuardrailEvidenceCapture({ actions: ['block'] });
    expect(guardrailEvidenceCaptureMatches([decision('audit')], cfg)).toBe(false);
    expect(guardrailEvidenceCaptureMatches([decision('ask')], cfg)).toBe(false);
    expect(guardrailEvidenceCaptureMatches([decision('transform')], cfg)).toBe(false);
  });

  it('supports ask-only and ask+block presets', () => {
    const askOnly = normalizeGuardrailEvidenceCapture({ actions: ['ask'] });
    expect(guardrailEvidenceCaptureMatches([decision('ask')], askOnly)).toBe(true);
    expect(guardrailEvidenceCaptureMatches([decision('block')], askOnly)).toBe(false);

    const highRisk = normalizeGuardrailEvidenceCapture({ actions: ['ask', 'block'] });
    expect(guardrailEvidenceCaptureMatches([decision('ask')], highRisk)).toBe(true);
    expect(guardrailEvidenceCaptureMatches([decision('block')], highRisk)).toBe(true);
    expect(guardrailEvidenceCaptureMatches([decision('audit')], highRisk)).toBe(false);
  });

  it('returns false for no decisions or an empty action set', () => {
    const cfg = normalizeGuardrailEvidenceCapture({ actions: ['block'] });
    expect(guardrailEvidenceCaptureMatches([], cfg)).toBe(false);
    expect(guardrailEvidenceCaptureMatches(null, cfg)).toBe(false);
    expect(guardrailEvidenceCaptureMatches([decision('block')], { ...cfg, actions: [] })).toBe(
      false,
    );
  });
});
