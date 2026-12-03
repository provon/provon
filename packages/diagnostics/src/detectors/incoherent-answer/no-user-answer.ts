import { evidenceRefsForEvent, normalizedText } from '../../trajectory/projection.js';
import type { DiagnosticEvidenceRef } from '../../trajectory/model.js';
import {
  buildObservation,
  type Observation,
  type DiagnosticDetector,
  type DetectorContext,
} from '../index.js';
import { detectEncodingAnomaly, detectRepetition } from './terminal-anomaly.js';

/**
 * Mechanical detector (detection-layer replacement for the internal-answer branch of
 * `incoherent-final-answer.ts`).
 *
 * The root agent never synthesized a user-facing terminal answer. The trajectory
 * projection already classified the terminal situation structurally:
 *  - `internal_instruction` — the run ended while the root was still directing a
 *    participant (its tail is an imperative delegation instruction);
 *  - `internal_artifact`   — the root tail is a non-answer status / action
 *    narration and the only terminal artifact is an internal action report.
 *
 * Either register is an objective, fail-closed fact about how the run ended, so
 * it closes straight into an `incoherent-answer` observation. The observation is
 * anchored to the root terminal tail event (the event the terminal-impact gate
 * understands) and carries the cross-layer internal artifact as secondary
 * grounding. The old scoring / confidence / repair-hint baggage is gone; the
 * objective rationale lives in `basis` and the semantic adjudication stays with
 * review.
 */
export const noUserAnswerDetector: DiagnosticDetector = {
  key: 'no-user-facing-terminal-answer',
  findingType: 'incoherent-answer',
  stage: 'final-answer',

  evaluate(ctx: DetectorContext): Observation[] {
    const trajectory = ctx.trajectory;
    if (trajectory.stepCount === 0) return [];

    const answerKind = trajectory.answerKind;
    const isInternal = answerKind === 'internal_instruction' || answerKind === 'internal_artifact';
    if (!isInternal) return [];

    // Judge the last cross-layer artifact; that is the terminal evidence. When
    // the projection cannot even account for non-empty terminal text, abstain:
    // that is our own ingestion defect, not the agent's answer quality.
    const candidateText = normalizedText(
      trajectory.terminalArtifactText ?? trajectory.terminalTailText,
    );
    if (!candidateText) return [];

    // A structurally internal terminal shape on its own is not incoherent: a
    // delegation-heavy run legitimately closes on an internal instruction. The
    // legacy detector only raised the internal-answer branch when the internal
    // artifact itself was encoding-corrupted or pathologically repetitive. Keep
    // that exact predicate — internal artifacts are analyzed verbatim (the
    // acted-query echo is the behavioral evidence), so a clean internal tail
    // closes nothing.
    if (!detectEncodingAnomaly(candidateText) && !detectRepetition(candidateText, ctx)) return [];

    const tailIndex = trajectory.terminalTailEventIndex;
    const artifactIndex = trajectory.terminalArtifactEventIndex;

    // Anchor the root tail first: it is the terminal root event the
    // terminal-impact gate resolves when there is no explicit final answer.
    let refs = evidenceRefsForEvent(trajectory, tailIndex);
    if (artifactIndex !== null && artifactIndex !== tailIndex) {
      refs = dedupeRefs([...refs, ...evidenceRefsForEvent(trajectory, artifactIndex)]);
    }
    // No account of the terminal tail means an ingestion defect; hold.
    if (refs.length === 0) return [];

    const tailEvent = tailIndex !== null ? (trajectory.events[tailIndex] ?? null) : null;

    const isInstruction = answerKind === 'internal_instruction';
    return [
      buildObservation(trajectory, {
        detectorKey: noUserAnswerDetector.key,
        categoryKey: noUserAnswerDetector.findingType,
        stage: noUserAnswerDetector.stage,
        signature: `no_user_answer:${answerKind}`,
        severity: 'medium',
        title: isInstruction
          ? 'Run ended on an internal task instruction rather than an answer'
          : 'Run ended on an internal artifact rather than an answer',
        summary: isInstruction
          ? 'The final response is an internal task instruction rather than an answer: the run ended while the agent was still directing a participant, with no user-facing answer.'
          : 'The final response is an uncontextualized internal artifact rather than an answer: the run produced an action/raw report with no user-facing answer.',
        basis:
          'The root agent never synthesized a user-facing terminal answer; its tail is a delegation instruction or non-answer status and the only executed artifact is an internal action report.',
        evidenceRefs: refs,
        anchorNode: tailEvent,
        metadata: {
          terminalAnswerKind: answerKind,
          finalAnswerLength: candidateText.length,
        },
      }),
    ];
  },
};

function dedupeRefs(refs: readonly DiagnosticEvidenceRef[]): DiagnosticEvidenceRef[] {
  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = `${ref.eventId ?? ''}:${ref.spanId ?? ''}:${ref.stepIndex ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
