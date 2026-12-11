import type { ReviewBundle, EvidenceFact } from '../review/schema.js';
import type { ReviewSignalView } from '../review/schema.js';
import type { ReviewFamily } from '../taxonomy/category.js';
import { builtinDiagnostic } from '../detectors/catalog.js';

/**
 * Hand-built minimal {@link ReviewBundle} for protocol/admission unit tests:
 * two facts and two signals (unsupported-claim + tool-result-misread). It is
 * deterministic and IO-free, so tests can assert admission/serialization
 * behavior without running detection or evidence closure.
 */
export function makeReviewBundle(): ReviewBundle {
  const facts: EvidenceFact[] = [
    {
      factId: 'fact:0',
      kind: 'tool_result',
      polarity: 'supporting',
      title: 'Search result',
      content: '0 rows returned',
      sequence: 1,
      sourceEventId: 'event-0',
      evidenceRefs: [],
    },
    {
      factId: 'fact:1',
      kind: 'final_answer',
      polarity: 'supporting',
      title: 'Final answer',
      content: 'The price is $999',
      sequence: 2,
      sourceEventId: 'event-1',
      evidenceRefs: [],
    },
  ];

  const signal = (
    signalId: string,
    categoryKey: string,
    directFactRefs: string[],
    facts: Record<string, unknown>,
    reviewFamily?: ReviewFamily,
    mechanicalStatement = `${categoryKey} mechanical statement`,
  ): ReviewSignalView => {
    const definition = builtinDiagnostic(categoryKey);
    const family = reviewFamily ?? definition.primaryReviewFamily;
    return {
      signalId,
      categoryKey: definition.type,
      mechanicalStatement,
      reviewFamily: family,
      reviewPolicy: {
        ...definition.review,
        family,
        categoryOptions: definition.review.allowedReclassifyTo.map((type) => {
          const target = builtinDiagnostic(type);
          return { type, label: target.label, description: target.description };
        }),
      },
      directFactRefs,
      facts,
      deterministicVerdict: 'inconclusive',
      deterministicReason: null,
    };
  };
  const signals: ReviewSignalView[] = [
    signal('sig-1', 'unsupported-claim', ['fact:1'], {
      claimText: 'The price is $999',
    }),
    signal(
      'sig-2',
      'tool-result-misread',
      ['fact:0', 'fact:1'],
      {
        claimedValue: 999,
        claimedEntity: 'price',
        actualValue: 0,
        actualEntity: 'search rows',
        actualCollectionPath: 'results.rows',
      },
      'numeric_values',
    ),
  ];

  return {
    conversationId: 'conversation-1',
    facts,
    trajectoryContext: {
      originalMessageCount: 2,
      detailedMessageCount: 2,
      segmentCount: 0,
      contentChars: 31,
      truncatedMessageCount: 0,
      items: facts.map((fact) => ({
        type: 'message' as const,
        factId: fact.factId,
        sourceEventId: fact.sourceEventId,
        sequence: fact.sequence,
        kind: fact.kind,
        title: fact.title,
        status: null,
        toolName: null,
        evidenceDistance: 0,
        content: fact.content,
        originalChars: fact.content?.length ?? 0,
        omittedChars: 0,
        truncated: false,
      })),
    },
    signals,
    signalEvidenceLinks: [
      { signalId: 'sig-1', factId: 'fact:1', evidenceRole: 'claim', polarity: 'supporting' },
      { signalId: 'sig-2', factId: 'fact:0', evidenceRole: 'tool_result', polarity: 'supporting' },
      {
        signalId: 'sig-2',
        factId: 'fact:1',
        evidenceRole: 'claimed_statement',
        polarity: 'supporting',
      },
    ],
    structuralRelations: [{ type: 'precedes', signalIds: ['sig-1', 'sig-2'] }],
    policyVersion: 'cdp-v4',
    discoveryPolicy: 'candidates_only',
    discoverableCategories: [],
  };
}
