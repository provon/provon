import { describe, expect, it } from 'vitest';
import type { DiagnosticTrajectoryEvent } from '../trajectory/model.js';
import { groundDeterministically } from './grounding.js';

describe('deterministic evidence grounding', () => {
  it('matches a claim when a URL in the claim exists in evidence', () => {
    const url = 'https://example.com/docs';
    const nodes = [node(`See ${url} for details.`)];

    const result = groundDeterministically(`Documentation is available at ${url}.`, nodes);

    expect(result).not.toBeNull();
    expect(result?.supportingEvidence.length).toBe(1);
    expect(result?.supportingEvidence[0]).toMatchObject({ eventId: 'event-0' });
  });

  it('returns null when a claim references an ID not found in evidence', () => {
    const nodes = [node('Ticket DEF-123 is still open.')];

    const result = groundDeterministically('Ticket ABC-999 was resolved.', nodes);

    expect(result).toBeNull();
  });

  it('returns null when a claim carries no high-specificity text form', () => {
    const nodes = [node('Some unrelated evidence.')];

    const result = groundDeterministically('The magic foo was updated.', nodes);

    expect(result).toBeNull();
  });

  it('selects the correct supporting evidence nodes from multiple candidates', () => {
    const nodes = [
      node('An unrelated status check.'),
      node('Ticket ABC-123 was resolved.'),
      node('Release v1.2.3 has shipped.'),
    ];

    const result = groundDeterministically('Ticket ABC-123 was resolved in release v1.2.3.', nodes);

    expect(result).not.toBeNull();
    expect(result?.supportingEvidence.length).toBe(2);
    expect(result?.confidence).toBe(1);
    expect(result?.rationale).toContain('ABC-123');
    expect(result?.rationale).toContain('1.2.3');
  });

  it('does not let a key term match as a substring of a longer word', () => {
    const nodes = [node('We observed rapid growth in the metrics.')];

    const result = groundDeterministically('The API gateway failed during the run.', nodes);

    expect(result).toBeNull();
  });

  it('matches camelCase identifiers and file paths on token boundaries', () => {
    const nodes = [node('The parseError surfaced when src/index.ts was edited.')];

    const result = groundDeterministically('The parseError came from src/index.ts.', nodes);

    expect(result).not.toBeNull();
    expect(result?.supportingEvidence.length).toBe(1);
  });

  it('does not let src/index.ts match src/index.tsx', () => {
    const nodes = [node('Only src/index.tsx was touched in this change.')];

    const result = groundDeterministically('The issue is in src/index.ts.', nodes);

    expect(result).toBeNull();
  });

  it('drops two-letter abbreviations and bare decimals as low-specificity terms', () => {
    const nodes = [node('The unrelated build log mentions 2.5 and IT infrastructure.')];

    const result = groundDeterministically('The IT setup shipped version 2.5.', nodes);

    expect(result).toBeNull();
  });
});

function node(
  content: string,
  overrides: Partial<DiagnosticTrajectoryEvent> = {},
): DiagnosticTrajectoryEvent {
  const index = node.counter ?? 0;
  node.counter = index + 1;

  return {
    kind: 'tool_result',
    title: 'Evidence',
    content,
    sequence: index,
    status: null,
    toolName: null,
    evidenceRefs: [
      {
        eventId: `event-${index}`,
        traceId: null,
        spanId: null,
        stepIndex: index,
        source: 'span',
      },
    ],
    metadata: {},
    ...overrides,
  };
}

node.counter = 0;
