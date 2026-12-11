import type { ReviewBundle, ReviewSignalView } from './schema.js';

/**
 * Typed decision questions for decision models.
 *
 * A decision model (System One protocol: liquid / fastino / typesafe / subq /
 * systemone) does not generate text. It answers named `choice` questions about
 * a `state`, so the review protocol is projected into one verdict question and
 * one benign-explanation question per signal. The chat request built by
 * {@link buildReviewRequest} stays the text-model path; both carry the SAME
 * neutral bundle, and both land in the same admission gate.
 */

export interface ReviewDecisionQuestion {
  type: 'choice';
  instructions: string;
  criteria?: Readonly<Record<string, string>>;
}

export interface ReviewDecisionRequest {
  /** The neutral review payload the questions are asked about. */
  state: string;
  questions: Readonly<Record<string, ReviewDecisionQuestion>>;
}

/** Choice value prefix for a `reclassified` verdict naming an allowed target. */
export const REVIEW_RECLASSIFY_PREFIX = 'reclassify:';

export function verdictQuestionKey(signalIndex: number): string {
  return `signal_${signalIndex}_verdict`;
}

export function benignQuestionKey(signalIndex: number): string {
  return `signal_${signalIndex}_benign`;
}

/**
 * Build the typed decision questions for one review bundle.
 *
 * `state` is the neutral review payload the caller already built with
 * {@link buildReviewRequest}; passing it in keeps the chat path and the decision
 * path on one serialization of the same bundle. Decision models cannot resolve
 * fact-id indirection across sections reliably, so each signal is enriched with
 * its own evidence facts (role, polarity, content) while the shared payload
 * stays authoritative for trajectory context.
 *
 * Returns null when no signal needs adjudication: decision models cannot
 * author the statements and citations global discovery requires, so a
 * discovery-only pass has nothing to ask them. Callers keep the chat path for
 * `whole_trajectory` discovery.
 */
export function buildDecisionReviewRequest(
  bundle: ReviewBundle,
  state: string,
): ReviewDecisionRequest | null {
  if (bundle.signals.length === 0) return null;
  const questions: Record<string, ReviewDecisionQuestion> = {};
  bundle.signals.forEach((signal, index) => {
    questions[verdictQuestionKey(index)] = verdictQuestion(signal, index);
    questions[benignQuestionKey(index)] = benignQuestion(signal, index);
  });
  return { state: decisionStateWithSignalFacts(bundle, state), questions };
}

/**
 * Inline each signal's cited facts into the shared neutral payload. The model
 * no longer has to join `signalEvidenceLinks` with `trajectoryContext.items`
 * by id, which decision models handle poorly; the chat reviewer keeps reading
 * the unmodified payload.
 */
function decisionStateWithSignalFacts(bundle: ReviewBundle, state: string): string {
  let payload: unknown;
  try {
    payload = JSON.parse(state);
  } catch {
    return state;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return state;
  const record = payload as Record<string, unknown>;
  if (!Array.isArray(record.signals)) return state;

  const factsById = new Map(bundle.facts.map((fact) => [fact.factId, fact]));
  const linksBySignal = new Map<string, Array<(typeof bundle.signalEvidenceLinks)[number]>>();
  for (const link of bundle.signalEvidenceLinks) {
    linksBySignal.set(link.signalId, [...(linksBySignal.get(link.signalId) ?? []), link]);
  }

  record.signals = record.signals.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
    const signalId = bundle.signals[index]?.signalId;
    if (!signalId) return entry;
    const evidenceFacts = (linksBySignal.get(signalId) ?? []).flatMap((link) => {
      const fact = factsById.get(link.factId);
      if (!fact) return [];
      return [
        {
          factId: fact.factId,
          evidenceRole: link.evidenceRole,
          polarity: link.polarity,
          kind: fact.kind,
          title: fact.title,
          content: fact.content,
        },
      ];
    });
    return { ...entry, evidenceFacts };
  });
  return JSON.stringify(record);
}

function verdictQuestion(signal: ReviewSignalView, index: number): ReviewDecisionQuestion {
  const policy = signal.reviewPolicy;
  return {
    type: 'choice',
    instructions: [
      `Judge signal ${signal.signalId} at state.signals[${index}].`,
      `Question: ${policy.reviewQuestion}`,
      `Confirmation criteria: ${policy.confirmationCriteria}`,
      'Decide only from the facts and trajectory context in state. Required evidence the closure does not contain means the signal cannot be confirmed.',
      'Answer this question only and do not propose additional findings.',
    ].join('\n'),
    criteria: {
      confirmed: 'The cited facts directly establish the issue and no benign explanation fits.',
      dismissed:
        'The facts show the issue did not happen, or a benign explanation accounts for them.',
      inconclusive: 'The available evidence cannot decide either way.',
      ...Object.fromEntries(
        policy.categoryOptions.map((option) => [
          `${REVIEW_RECLASSIFY_PREFIX}${option.type}`,
          `${option.label}: ${option.description}`,
        ]),
      ),
    },
  };
}

function benignQuestion(signal: ReviewSignalView, index: number): ReviewDecisionQuestion {
  const confusable = signal.reviewPolicy.evidenceRequirements?.confusableWith ?? [];
  const criteria: Record<string, string> = {
    none: 'No benign explanation fits the facts; the signal stands on its evidence.',
    uncertain: 'A benign explanation may fit, but the facts cannot decide.',
  };
  confusable.forEach((explanation, optionIndex) => {
    criteria[`b${optionIndex + 1}`] = explanation;
  });
  return {
    type: 'choice',
    instructions: [
      `Which explanation best accounts for the facts of signal ${signal.signalId} at state.signals[${index}]?`,
      'Pick a benign explanation when one fully accounts for the facts; pick none only when none fits.',
    ].join('\n'),
    criteria,
  };
}
