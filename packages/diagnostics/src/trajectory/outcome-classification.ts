/**
 * Common "is this a negative tool result?" classification.
 *
 * Three tool-use detectors (tool-result-misread,
 * negative-tool-result-ignored, repeated-failed-tool-use) each carried a copy
 * of this predicate. The copies genuinely diverged in *how an empty result is
 * treated*, so rather than force one behavior (which would flip existing
 * gating), the single function expresses that difference through an
 * explicit {@link EmptyResultPolicy}:
 *
 * - `text_negative` (contradiction, negative-tool-result-ignored): a structural
 *   `empty` status is negative only when the catalog does not mark the tool
 *   inert *and* the empty content reads as a negative outcome; prose emptiness
 *   ("0 results") is not special-cased and simply falls through to the
 *   negative-outcome text check.
 * - `opt_in` (repeated-failed-tool-use): a structural `empty` status *or* prose
 *   emptiness is a failure only when the catalog does not mark emptiness inert
 *   and — absent a catalog opinion — the deployment opts in via
 *   `emptyCountsAsFailure`.
 *
 * Both policies share the always-negative `error` head and the same
 * kind/ERROR/negative-text tail, which is the reason to share one function.
 */

import type { DiagnosticTrajectoryEvent, DiagnosticTrajectory } from './model.js';
import type { DetectorInput } from '../detectors/types.js';
import { claimsPositiveOutcome, looksNegativeOutcome } from '../lexicon/outcome.js';
import { nodeEvidenceText } from '../detectors/signal-builder.js';
import { EXECUTION_NODE_KINDS } from './event-roles.js';
import { claimKeyTerms } from '../claims/term-extraction.js';

/** How a detector classifies empty tool results. See module docs. */
export type EmptyResultPolicy =
  | { readonly kind: 'text_negative' }
  | { readonly kind: 'opt_in'; readonly emptyCountsAsFailure: boolean };

/** Prose emptiness ("0 results / no records") detected via the legal-empty lexicon. */
export function looksLikeEmptyResult(ctx: DetectorInput, node: DiagnosticTrajectoryEvent): boolean {
  if (!node.content) return false;
  return ctx.env.lexicon.matches('runtimeLegalEmptyResult', node.content);
}

/** Whether a node represents a negative tool/retrieval outcome. */
export function isNegativeEvidenceNode(
  ctx: DetectorInput,
  node: DiagnosticTrajectoryEvent,
  policy: EmptyResultPolicy,
): boolean {
  const eventStatus = node.status;
  if (eventStatus === 'error') return true;

  if (policy.kind === 'opt_in') {
    if (eventStatus === 'empty' || looksLikeEmptyResult(ctx, node)) {
      // Empty (structural or prose) is a failure only when the catalog does not
      // mark emptiness inert and, absent a catalog opinion, the deployment opts in.
      if (node.toolName) {
        const inert = ctx.env.toolBehavior?.emptyIsInert?.(node.toolName);
        if (inert !== null && inert !== undefined) return !inert;
      }
      return policy.emptyCountsAsFailure;
    }
  } else if (eventStatus === 'empty') {
    // Without a catalog opinion, an empty status alone is not treated as a
    // failure; require textual negative evidence.
    if (node.toolName && ctx.env.toolBehavior?.emptyIsInert?.(node.toolName) === true) {
      return false;
    }
    return looksNegativeOutcome(ctx.env.lexicon, node.content ?? node.title ?? '');
  }

  return (
    node.kind === 'error' ||
    node.status?.toUpperCase() === 'ERROR' ||
    Boolean(node.content && looksNegativeOutcome(ctx.env.lexicon, node.content))
  );
}

/**
 * Whether a later step corrects a negative `sourceNode` before its result is
 * acted upon: a subsequent execution node with a positive (non-negative)
 * outcome that either shares key terms with the source, is an explicit
 * verification step, or reuses the same tool.
 *
 * The two former copies differed only cosmetically (`overlappingTermCount > 0`
 * vs `some(includes)`); both mean "at least one overlapping key term", unified
 * here.
 */
export function hasCorrectionAfterNode(
  ctx: DetectorInput,
  conversation: DiagnosticTrajectory,
  sourceNode: DiagnosticTrajectoryEvent,
): boolean {
  if (sourceNode.sequence === null) return false;
  const sourceTerms = claimKeyTerms(nodeEvidenceText(sourceNode), ctx.env.lexicon);
  return conversation.events.some((node) => {
    if (node.sequence === null || node.sequence <= sourceNode.sequence!) return false;
    if (!EXECUTION_NODE_KINDS.has(node.kind)) return false;
    if (!node.content) return false;
    if (
      !claimsPositiveOutcome(ctx.env.lexicon, node.content) ||
      looksNegativeOutcome(ctx.env.lexicon, node.content)
    ) {
      return false;
    }
    if (sourceTerms.length > 0) {
      const text = nodeEvidenceText(node).toLowerCase();
      return sourceTerms.some((term) => text.includes(term.toLowerCase()));
    }
    return (
      node.isVerificationStep ||
      Boolean(sourceNode.toolName && node.toolName && sourceNode.toolName === node.toolName)
    );
  });
}
