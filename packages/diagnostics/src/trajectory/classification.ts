import type { CompiledLexicon } from '../lexicon/types.js';
import { looksNegativeOutcome } from '../lexicon/outcome.js';
import type { DiagnosticTrajectoryEvent } from './model.js';

export interface ToolBehaviorPolicy {
  mutates?(toolName: string): boolean | null;
  emptyIsInert?(toolName: string): boolean | null;
  isTerminalHandoff?(toolName: string, status: string | null): boolean | null;
}

/** Inputs needed to classify projected events, independent of detector execution. */
export interface DiagnosticTrajectoryClassificationPolicy {
  readonly lexicon: CompiledLexicon;
  readonly toolBehavior?: ToolBehaviorPolicy | null;
}

export interface DiagnosticTrajectoryClassifier {
  isNegative(event: DiagnosticTrajectoryEvent): boolean;
  isMutation(
    event: DiagnosticTrajectoryEvent,
    fields: readonly (string | null | undefined)[],
  ): boolean;
  isVerification(text: string): boolean;
}

export function createDiagnosticTrajectoryClassifier(
  policy: DiagnosticTrajectoryClassificationPolicy,
): DiagnosticTrajectoryClassifier {
  return {
    isNegative(event) {
      if (event.status === 'error') return true;
      if (event.status === 'empty' && event.toolName) {
        const inert = policy.toolBehavior?.emptyIsInert?.(event.toolName);
        if (inert === true) return false;
        if (inert === false) return true;
      }
      // An internal reasoning/scratchpad tool quotes outcomes in its text but
      // never reports one of its own; do not let that text drive the decision.
      if (event.toolName && policy.lexicon.matches('inertReasoningTool', event.toolName)) {
        return false;
      }
      return looksNegativeOutcome(
        policy.lexicon,
        [event.title, event.content, event.outputPreview].filter(Boolean).join('\n'),
      );
    },
    isMutation(event, fields) {
      if (event.toolName) {
        const structural = policy.toolBehavior?.mutates?.(event.toolName);
        if (structural !== null && structural !== undefined) return structural;
      }
      return policy.lexicon.matches('mutation', fields.filter(Boolean).join(' '));
    },
    isVerification(text) {
      return policy.lexicon.matches('verification', text);
    },
  };
}

export function eventLooksLikeMutation(
  policy: DiagnosticTrajectoryClassificationPolicy,
  event: DiagnosticTrajectoryEvent,
  fields: readonly (string | null | undefined)[],
): boolean {
  return createDiagnosticTrajectoryClassifier(policy).isMutation(event, fields);
}

export function isVerificationLikeText(
  policy: DiagnosticTrajectoryClassificationPolicy,
  text: string,
): boolean {
  return policy.lexicon.matches('verification', text);
}
