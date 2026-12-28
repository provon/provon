import type {
  CaseAssessment,
  ProposalEvidenceAssessment,
  ReviewBundle,
  ReviewSignalView,
  SignalVerdict,
  SignalVerdictDecision,
} from './schema.js';
import {
  benignQuestionKey,
  REVIEW_RECLASSIFY_PREFIX,
  verdictQuestionKey,
} from './decision-request.js';

/**
 * Projects typed decision-model answers back onto the {@link SignalVerdict}
 * protocol the mechanical admission gate validates.
 *
 * A decision model only votes: it cannot author a finding statement or cite
 * fact ids. A `confirmed`/`reclassified` vote therefore compiles the statement
 * from the signal's detector-authored mechanical headline and cites the
 * signal's own supporting evidence closure. Everything else (case assessment,
 * ruled-out benign explanation, evidence sufficiency) is derived from the two
 * answers. Any contradiction — a confirm while a benign explanation still
 * fits, insufficient evidence, an unauthorized reclassification — leaves the
 * evidence block open so admission fails closed.
 */
export function parseDecisionReviewAnswers(
  answers: Readonly<Record<string, unknown>> | null | undefined,
  bundle: ReviewBundle,
): SignalVerdict[] {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
    throw new Error('decision response is missing answers');
  }
  return bundle.signals.map((signal, index) => verdictFor(signal, index, bundle, answers));
}

interface BenignAssessment {
  normalExplanation: string | null;
  ruledOut: boolean;
}

function verdictFor(
  signal: ReviewSignalView,
  index: number,
  bundle: ReviewBundle,
  answers: Readonly<Record<string, unknown>>,
): SignalVerdict {
  const answer = readChoiceAnswer(answers[verdictQuestionKey(index)]);
  const benign = benignAssessment(
    signal,
    readChoiceAnswer(answers[benignQuestionKey(index)])?.choice,
  );
  const base = {
    signalId: signal.signalId,
    supportingFactIds: supportingFactIds(signal.signalId, bundle),
    contradictingFactIds: contradictingFactIds(signal.signalId, bundle),
    causalRole: 'independent' as const,
    parentSignalId: null,
    findingStatement: '',
    caseAssessment: 'insufficient_information' as CaseAssessment,
    evidence: openEvidence(benign),
    ...(answer?.confidence !== null && answer?.confidence !== undefined
      ? { confidence: answer.confidence }
      : {}),
  };

  switch (answer?.choice) {
    case 'dismissed':
      return {
        ...base,
        disposition: 'dismissed',
        caseAssessment: 'no_supported_issue_present',
      };
    case 'confirmed':
      return publishable(base, signal, benign, null);
    default: {
      const target = reclassifyTarget(answer?.choice, signal);
      if (target) return publishable(base, signal, benign, target);
      return { ...base, disposition: 'inconclusive' };
    }
  }
}

/**
 * A decision model has no text authoring, so it may only publish signals whose
 * proposition the detector already stated mechanically. An unclosed lexical
 * lead stays inconclusive: publishing its cue label as a finding statement
 * would be noise, not evidence.
 */
function publishable(
  base: Omit<SignalVerdict, 'disposition'>,
  signal: ReviewSignalView,
  benign: BenignAssessment,
  reclassifiedTo: string | null,
): SignalVerdict {
  const statement = signal.mechanicalStatement.trim();
  if (!statement || signal.deterministicVerdict === 'inconclusive') {
    return { ...base, disposition: 'inconclusive' };
  }
  const disposition: SignalVerdictDecision = reclassifiedTo ? 'reclassified' : 'confirmed';
  return {
    ...base,
    disposition,
    ...(reclassifiedTo ? { categoryKey: reclassifiedTo } : {}),
    findingStatement: statement,
    // A benign explanation that still fits contradicts the affirmative vote:
    // record the model's own case assessment so admission rejects it as
    // unsupported instead of publishing on a half-closed assessment.
    caseAssessment: benign.normalExplanation
      ? 'no_supported_issue_present'
      : 'supported_issue_present',
    evidence:
      benign.ruledOut && !benign.normalExplanation
        ? {
            missingFactIds: [],
            normalExplanation: null,
            normalExplanationRuledOut: true,
            evidenceSufficiency: 'sufficient',
          }
        : openEvidence(benign),
  };
}

function reclassifyTarget(
  choice: string | null | undefined,
  signal: ReviewSignalView,
): string | null {
  if (!choice || !choice.startsWith(REVIEW_RECLASSIFY_PREFIX)) return null;
  const target = choice.slice(REVIEW_RECLASSIFY_PREFIX.length);
  return signal.reviewPolicy.categoryOptions.some((option) => option.type === target)
    ? target
    : null;
}

function benignAssessment(
  signal: ReviewSignalView,
  choice: string | null | undefined,
): BenignAssessment {
  if (choice === 'none') return { normalExplanation: null, ruledOut: true };
  if (choice?.startsWith('b')) {
    const confusable = signal.reviewPolicy.evidenceRequirements?.confusableWith ?? [];
    const explanation = confusable[Number(choice.slice(1)) - 1];
    if (explanation) return { normalExplanation: explanation, ruledOut: false };
  }
  return { normalExplanation: null, ruledOut: false };
}

function openEvidence(benign: BenignAssessment): ProposalEvidenceAssessment {
  return {
    missingFactIds: [],
    normalExplanation: benign.normalExplanation,
    normalExplanationRuledOut: benign.ruledOut,
    evidenceSufficiency: 'insufficient',
  };
}

function supportingFactIds(signalId: string, bundle: ReviewBundle): string[] {
  return factIdsWhere(bundle, signalId, 'supporting');
}

function contradictingFactIds(signalId: string, bundle: ReviewBundle): string[] {
  return factIdsWhere(bundle, signalId, 'contradicting');
}

function factIdsWhere(
  bundle: ReviewBundle,
  signalId: string,
  polarity: 'supporting' | 'contradicting',
): string[] {
  const ids: string[] = [];
  for (const link of bundle.signalEvidenceLinks) {
    if (link.signalId !== signalId || link.polarity !== polarity) continue;
    if (!ids.includes(link.factId)) ids.push(link.factId);
  }
  return ids;
}

interface ChoiceAnswer {
  choice: string;
  confidence: number | null;
}

function readChoiceAnswer(answer: unknown): ChoiceAnswer | null {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return null;
  const record = answer as { choice?: unknown; confidence?: unknown };
  if (typeof record.choice !== 'string' || !record.choice.trim()) return null;
  const confidence =
    typeof record.confidence === 'number' && Number.isFinite(record.confidence)
      ? Math.min(1, Math.max(0, record.confidence))
      : null;
  return { choice: record.choice.trim().toLowerCase(), confidence };
}
