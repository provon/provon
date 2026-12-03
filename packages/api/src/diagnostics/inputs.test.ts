import { describe, expect, it } from 'vitest';
import { parseRulePatch } from './inputs.js';

function baseConfiguration() {
  return {
    keywords: [],
    minSignalScore: 0.25,
    minDiagnosticConfidence: 0.25,
    reviewModel: null,
    reviewerDiscoveryPolicy: 'candidates_only' as const,
  };
}

describe('parseRulePatch detectorSettings / lexicon validation', () => {
  it('accepts an empty configuration', async () => {
    const result = parseRulePatch({ configuration: baseConfiguration() });
    expect(result).not.toBeInstanceOf(Response);
    if (result instanceof Response) return;
    expect(result.kind).toBe('configuration');
  });

  it.each(['auto', 'conditional'])('rejects a %s reviewer discovery policy', async (mode) => {
    const result = parseRulePatch({
      configuration: { ...baseConfiguration(), reviewerDiscoveryPolicy: mode },
    });
    expect(result).toBeInstanceOf(Response);
    if (!(result instanceof Response)) return;
    expect(result.status).toBe(400);
    expect(await result.text()).toContain('candidates_only, whole_trajectory');
  });

  it('rejects a detector-settings group that is not overridable', async () => {
    const result = parseRulePatch({
      configuration: {
        ...baseConfiguration(),
        detectorSettings: { guardrails: { requireErrorStatus: false } },
      },
    });
    expect(result).toBeInstanceOf(Response);
    if (!(result instanceof Response)) return;
    expect(result.status).toBe(400);
    expect(await result.text()).toContain('guardrails');
  });

  it('rejects the former sensitiveInformationDisclosure group (no overridable groups remain)', async () => {
    const result = parseRulePatch({
      configuration: {
        ...baseConfiguration(),
        detectorSettings: { sensitiveInformationDisclosure: { bogus: 1 } },
      },
    });
    expect(result).toBeInstanceOf(Response);
    if (!(result instanceof Response)) return;
    expect(await result.text()).toContain('sensitiveInformationDisclosure');
  });

  it('accepts an empty detectorSettings object', async () => {
    const result = parseRulePatch({
      configuration: {
        ...baseConfiguration(),
        detectorSettings: {},
      },
    });
    expect(result).not.toBeInstanceOf(Response);
  });

  it('rejects an unknown lexicon locale', async () => {
    const result = parseRulePatch({
      configuration: { ...baseConfiguration(), lexicon: { locales: ['klingon'] } },
    });
    expect(result).toBeInstanceOf(Response);
    if (!(result instanceof Response)) return;
    expect(await result.text()).toContain('locales');
  });

  it('rejects an unknown lexicon table key in extraTables', async () => {
    const result = parseRulePatch({
      configuration: {
        ...baseConfiguration(),
        lexicon: { extraTables: { notATable: [{ id: 'x', phrase: 'foo' }] } },
      },
    });
    expect(result).toBeInstanceOf(Response);
    if (!(result instanceof Response)) return;
    expect(await result.text()).toContain('notATable');
  });

  it('rejects an extraTables pattern whose phrase is not a valid regex', async () => {
    const result = parseRulePatch({
      configuration: {
        ...baseConfiguration(),
        lexicon: {
          extraTables: {
            planActionLog: [{ id: 'bad', phrase: '(unclosed' }],
          },
        },
      },
    });
    expect(result).toBeInstanceOf(Response);
    if (!(result instanceof Response)) return;
    expect(await result.text()).toContain('regular expression');
  });

  it('accepts a well-formed extraTables cue on a known table', async () => {
    const result = parseRulePatch({
      configuration: {
        ...baseConfiguration(),
        lexicon: {
          locales: ['en', 'zh'],
          disableBuiltinIds: ['some.cue'],
          extraTables: {
            planActionLog: [{ id: 'gui.narration', phrase: 'searched the|clicked' }],
          },
        },
      },
    });
    expect(result).not.toBeInstanceOf(Response);
  });

  it('accepts whole_trajectory discovery and round-trips it', async () => {
    const result = parseRulePatch({
      configuration: { ...baseConfiguration(), reviewerDiscoveryPolicy: 'whole_trajectory' },
    });
    expect(result).not.toBeInstanceOf(Response);
    if (result instanceof Response) return;
    if (result.kind !== 'configuration') return;
    expect(result.configuration.reviewerDiscoveryPolicy).toBe('whole_trajectory');
  });

  it('rejects an unknown reviewerDiscoveryPolicy value', async () => {
    const result = parseRulePatch({
      configuration: { ...baseConfiguration(), reviewerDiscoveryPolicy: 'yes' },
    });
    expect(result).toBeInstanceOf(Response);
    if (!(result instanceof Response)) return;
    expect(await result.text()).toContain('reviewerDiscoveryPolicy');
  });

  it('rejects an omitted reviewerDiscoveryPolicy', async () => {
    const result = parseRulePatch({
      configuration: {
        keywords: [],
        minSignalScore: 0.25,
        minDiagnosticConfidence: 0.25,
        reviewModel: null,
      },
    });
    expect(result).toBeInstanceOf(Response);
    if (!(result instanceof Response)) return;
    expect(await result.text()).toContain('reviewerDiscoveryPolicy');
  });
});
