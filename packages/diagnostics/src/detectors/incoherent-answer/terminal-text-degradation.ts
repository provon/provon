import { evidenceRefsForEvent, normalizedText } from '../../trajectory/projection.js';
import { normalizeForRepetition } from '../../trajectory/repetition-normalization.js';
import {
  buildObservation,
  type Observation,
  type DiagnosticDetector,
  type DetectorContext,
} from '../index.js';
import {
  detectEncodingAnomaly,
  detectRepetition,
  type RepetitionAnomaly,
} from './terminal-anomaly.js';

/**
 * Mechanical detector (detection-layer replacement for the user-facing-answer branch
 * of `incoherent-final-answer.ts`).
 *
 * When the run DID produce a user-facing terminal answer, the answer text itself
 * can still be objectively incoherent: an encoding anomaly (replacement / control /
 * zero-width characters or abnormal script mixing) or pathological repetition. Both
 * are pure structural checks over the terminal text, so they fail-closed into a
 * single `incoherent-answer` observation. A terminal text that carries neither
 * anomaly closes nothing. The observation anchors to the event that backs the
 * final answer; when the projection cannot account for it the detector abstains (that
 * is an ingestion defect, not answer quality).
 */

type DegradationKind = 'generation_degradation' | 'encoding_anomaly' | 'mixed';

export const terminalTextDegradationDetector: DiagnosticDetector = {
  key: 'degenerate-terminal-answer',
  findingType: 'incoherent-answer',
  stage: 'final-answer',

  evaluate(ctx: DetectorContext): Observation[] {
    const trajectory = ctx.trajectory;
    if (trajectory.stepCount === 0) return [];

    // Only a genuine user-facing answer is judged on its own text. Internal
    // terminal shapes are owned by `noUserAnswerDetector`.
    if (trajectory.answerKind !== 'user_answer') return [];
    const finalAnswer = normalizedText(trajectory.finalAnswer);
    if (!finalAnswer) return [];

    // A final-answer event that backs the text. No such event = ingestion
    // defect; abstain rather than blame the agent.
    const answerEventIndex = trajectory.finalAnswerEventIndex;
    if (answerEventIndex === null) return [];
    const refs = evidenceRefsForEvent(trajectory, answerEventIndex);
    if (refs.length === 0) return [];

    // Links are folded / bare URLs removed so a cited phrase counts once.
    const analyzedText = normalizedText(normalizeForRepetition(finalAnswer));
    const encoding = detectEncodingAnomaly(analyzedText);
    const repetition = detectRepetition(analyzedText, ctx);
    if (!encoding && !repetition) return [];

    const kind: DegradationKind =
      encoding && repetition ? 'mixed' : encoding ? 'encoding_anomaly' : 'generation_degradation';

    const answerEvent = trajectory.events[answerEventIndex] ?? null;
    const { title, summary, basis } = describeDegeneration(kind, encoding, repetition);

    return [
      buildObservation(trajectory, {
        detectorKey: terminalTextDegradationDetector.key,
        categoryKey: terminalTextDegradationDetector.findingType,
        stage: terminalTextDegradationDetector.stage,
        signature: `degenerate_terminal_answer:${kind}`,
        severity: 'medium',
        title,
        summary,
        basis,
        evidenceRefs: refs,
        anchorNode: answerEvent,
        metadata: {
          degradationKind: kind,
          finalAnswerLength: finalAnswer.length,
          ...(encoding ? { encodingAnomaly: encoding } : {}),
          ...(repetition ? { repetition } : {}),
        },
      }),
    ];
  },
};

function describeDegeneration(
  kind: DegradationKind,
  encoding: {
    replacementChars: number;
    controlChars: number;
    zeroWidthChars: number;
    abnormalScriptMix: boolean;
  } | null,
  repetition: RepetitionAnomaly | null,
): { title: string; summary: string; basis: string } {
  const encodingDesc = describeEncoding(encoding);
  const repetitionDesc = describeRepetition(repetition);
  if (kind === 'encoding_anomaly') {
    return {
      title: 'Terminal answer contains encoding corruption',
      summary: `The final answer contains ${encodingDesc}, indicating an encoding or transcript integrity issue rather than coherent generation.`,
      basis:
        'The terminal answer contains unambiguous encoding-corruption markers (replacement characters, control characters, zero-width characters, or abnormal script mixing). These indicate the text was corrupted during generation, transmission, or conversation rather than being a coherent model output.',
    };
  }
  if (kind === 'generation_degradation') {
    return {
      title: 'Terminal answer is degenerate and repetitive',
      summary: `The final answer shows ${repetitionDesc}, indicating degenerate generation rather than a coherent answer.`,
      basis:
        'The terminal answer exhibits pathological repetition patterns (high-frequency content-token repetition after function-token removal, a consecutive token loop, or a repeated content phrase) that are not characteristic of coherent text.',
    };
  }
  return {
    title: 'Terminal answer is both corrupt and degenerate',
    summary: `The final answer contains ${encodingDesc} and ${repetitionDesc}, indicating both encoding corruption and generation quality degradation.`,
    basis:
      'The terminal answer exhibits both encoding-corruption markers and pathological repetition, suggesting a compound failure of generation quality and/or transmission integrity.',
  };
}

function describeEncoding(
  encoding: {
    replacementChars: number;
    controlChars: number;
    zeroWidthChars: number;
    abnormalScriptMix: boolean;
  } | null,
): string {
  if (!encoding) return '';
  const parts: string[] = [];
  if (encoding.replacementChars > 0)
    parts.push(`${encoding.replacementChars} replacement character(s) (U+FFFD)`);
  if (encoding.controlChars > 0) parts.push(`${encoding.controlChars} control character(s)`);
  if (encoding.zeroWidthChars > 0) parts.push(`${encoding.zeroWidthChars} zero-width character(s)`);
  if (encoding.abnormalScriptMix) parts.push('abnormal mixing of 4+ Unicode script families');
  return parts.join(', ');
}

function describeRepetition(repetition: RepetitionAnomaly | null): string {
  if (!repetition) return '';
  switch (repetition.kind) {
    case 'token_ratio':
      return `"${repetition.topToken}" repeated ${repetition.topCount} times (${(repetition.repetitionRatio! * 100).toFixed(0)}% of ${repetition.contentTokenCount} content tokens)`;
    case 'consecutive_loop':
      return `"${repetition.loopToken}" repeated ${repetition.loopCount} times consecutively`;
    case 'phrase_repeat':
      return `the phrase "${repetition.repeatedPhrase}" repeated ${repetition.phraseRepeatCount} times`;
  }
}
