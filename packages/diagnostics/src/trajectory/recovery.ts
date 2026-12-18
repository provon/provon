import type { CompiledLexicon } from '../lexicon/types.js';
import { classifyToolResultOutcome } from './tool-result-outcome.js';
import type { DiagnosticTrajectoryEvent, DiagnosticTrajectory } from './model.js';

/**
 * Recovery judgment for an error/failure evidence node.
 *
 * Recovery is assessed over the whole conversation (cross-agent), not just a
 * local range: an error in a sub-agent may be recovered by an alternative path
 * or verification step in the parent agent.
 *
 * Structural evidence decides:
 * 1. same-tool retry - a later structurally successful node for the same tool,
 *    only when the retry plausibly targets the same operation (common concrete
 *    reference), not any later unrelated success;
 * 2. verification - a later node explicitly marked as a verification step;
 * 3. alternative path - a different-tool success sharing a concrete reference
 *    (URL/id/path/quoted string) with the error, never a generic content word.
 *
 * Unrelated successes never suppress an error. When no structural link exists
 * the assessment is `recovered: false`.
 */
export interface RecoveryAssessment {
  recovered: boolean;
  recoveryType: 'same_tool_retry' | 'alternative_path' | 'verification' | null;
  recoveryEventIds: string[];
}

export interface RecoveryContext {
  trajectory: DiagnosticTrajectory;
  /**
   * Lexicon used to infer a result's success when source status is unavailable
   * (the common case). When omitted only an explicit `ok` status counts.
   */
  lexicon?: CompiledLexicon;
  /**
   * Exclusive sequence floor for cluster-scoped recovery. A repeated-operation
   * cluster's own calls and paired results must not be treated as recovery of
   * that same cluster; recovery starts only after the whole cluster ends.
   */
  afterSequence?: number;
}

const EXECUTION_NODE_KINDS: ReadonlySet<DiagnosticTrajectoryEvent['kind']> = new Set([
  'tool_call',
  'tool_result',
  'inference',
  'retrieval',
  'invoke_agent',
  'span',
  'event',
]);

function isSuccessfulNode(node: DiagnosticTrajectoryEvent, lexicon?: CompiledLexicon): boolean {
  if (node.status === 'ok') return true;
  // Without a lexicon we cannot infer success from an unknown-status result.
  if (!lexicon) return false;
  return classifyToolResultOutcome(lexicon, node) === 'success';
}

const REFERENCE_RE =
  /https?:\/\/\S+|\b[A-Z]{2,}-\d+\b|(?:\.{0,2}\/)?[\w.-]+\/[\w./-]+\.[a-z0-9]{1,10}|["'][^"']{3,}["']/gi;

function concreteReferences(node: DiagnosticTrajectoryEvent): Set<string> {
  const text = [node.title, node.toolName, node.content].filter(Boolean).join('\n');
  const refs = new Set<string>();
  for (const match of text.matchAll(REFERENCE_RE)) {
    const value = match[0]?.toLowerCase().replace(/^["']|["']$/g, '');
    if (value && value.length >= 4) refs.add(value);
  }
  return refs;
}

export function assessRecovery(
  errorNode: DiagnosticTrajectoryEvent,
  ctx: RecoveryContext,
): RecoveryAssessment {
  const errorSequence = errorNode.sequence;
  const recoveryStartSequence = ctx.afterSequence ?? errorSequence;
  if (recoveryStartSequence === null) {
    return { recovered: false, recoveryType: null, recoveryEventIds: [] };
  }
  const errorReferences = concreteReferences(errorNode);
  const errorTool = errorNode.toolName ?? null;

  for (const node of ctx.trajectory.events) {
    if (node.sequence === null || node.sequence <= recoveryStartSequence) continue;
    if (!EXECUTION_NODE_KINDS.has(node.kind)) continue;
    if (!isSuccessfulNode(node, ctx.lexicon)) continue;

    const eventId = node.evidenceRefs.find((ref) => ref.eventId !== null)?.eventId ?? null;
    const eventIds = eventId ? [eventId] : [];

    // Identify the operation on each side by structured tool name, falling
    // back to a normalized span title for non-tool execution spans (model
    // calls). A named retry of an un-named error span (or vice versa) is still
    // recognized as the same operation when the labels coincide.
    const errorLabel = operationLabel(errorTool ?? errorNode.title);
    const retryLabel = operationLabel(node.toolName ?? node.title);
    const sameOperation = errorLabel !== null && errorLabel === retryLabel;
    if (sameOperation) {
      if (errorReferences.size === 0 || shareAny(errorReferences, concreteReferences(node))) {
        return { recovered: true, recoveryType: 'same_tool_retry', recoveryEventIds: eventIds };
      }
    }

    if (node.isVerificationStep) {
      return { recovered: true, recoveryType: 'verification', recoveryEventIds: eventIds };
    }

    if (errorReferences.size > 0 && node.content) {
      if (shareAny(errorReferences, concreteReferences(node))) {
        return { recovered: true, recoveryType: 'alternative_path', recoveryEventIds: eventIds };
      }
    }
  }

  return { recovered: false, recoveryType: null, recoveryEventIds: [] };
}

function shareAny(left: Set<string>, right: Set<string>): boolean {
  for (const value of left) if (right.has(value)) return true;
  return false;
}

/**
 * Normalized operation label for non-tool execution spans (e.g. model calls).
 * "model_call_retry" and "model call (2nd attempt)" collapse to "model call",
 * so a successful repeat of the same operation is recognized as a retry even
 * when no structured tool name is available.
 */
function operationLabel(title: string | null): string | null {
  if (!title) return null;
  return (
    title
      .toLowerCase()
      .replace(/[_-]+/g, ' ')
      .replace(/\b(?:retry|retries|attempt|attempts|rerun|again)\b/g, ' ')
      .replace(/\b\d+(?:st|nd|rd|th)?\b/g, ' ')
      // Keep any Unicode letter/number/mark and spaces; drop only punctuation
      // and symbols. An earlier ASCII-only whitelist (`[^a-z0-9 ]+`) erased
      // every CJK / non-Latin tool title, so a Chinese-named operation
      // normalized to an empty label and `assessRecovery` could never match a
      // retry of it against its own failure - suppressing recovery detection
      // and inflating false positives on non-Latin deployments.
      .replace(/[^\p{L}\p{N}\p{M} ]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim() || null
  );
}
