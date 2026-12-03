import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import { representativeEvent } from '../../trajectory/evidence-references.js';
import { assessRecovery } from '../../trajectory/recovery.js';
import { signatureToken } from '../../trajectory/projection.js';
import { buildObservation } from '../index.js';
import type { Observation, DiagnosticDetector, DetectorContext } from '../index.js';
import { eventRef } from '../signal-builder.js';

/**
 * Mechanical sequence detector (detection-layer replacement for the non-convergence
 * "repeated similar messages" branch).
 *
 * A loop is a structurally closed fact readable off the event sequence, so it
 * needs no model:
 *
 *  - **identical operation**: the same tool invoked with a *stable-argument*
 *    fingerprint repeats N times. A changing command ("read page 3" vs "read
 *    47") is a distinct attempt and never collapses into a loop; equality is
 *    deliberately byte-level on the serialized arguments.
 *  - **blind run**: a long stretch of consecutive calls whose paired result is
 *    an unobserved placeholder (e.g. a screen unavailable in the text export),
 *    i.e. the agent keeps acting without ever receiving a usable observation.
 *
 * Exactly one loop is reported per conversation, with the blind run taking
 * precedence over the strongest identical-operation group (a whole blind GUI
 * run is more informative than its per-operation sub-groups). The anchor is the
 * cluster's most informative internal turn (see {@link representativeEvent}),
 * never a head/tail boundary.
 *
 * Recovery is assessed structurally over the whole conversation
 * ({@link assessRecovery}); a loop the agent later escaped via a same-tool
 * success / verification / alternative path is flagged `recovered` and withheld
 * by the objective gate for this category.
 */

// Thresholds (mirror `DEFAULT_DETECTOR_SETTINGS.nonConvergence`; declared locally
// so the detector is self-contained and never edits the settings module).
const MIN_REPEATED_OPERATIONS = 6;
const MIN_REPEATED_NAVIGATION_OPERATIONS = 4;
const MIN_CONSECUTIVE_UNOBSERVED_RESULTS = 25;

interface RepeatGroup {
  tool: string | null;
  nodes: DiagnosticTrajectoryEvent[];
  kind: 'operation' | 'blind';
}

export const repeatedIdenticalOperationDetector: DiagnosticDetector = {
  key: 'repeated-identical-operation',
  findingType: 'repetition-no-progress',
  stage: 'verification',

  evaluate(ctx: DetectorContext): Observation[] {
    const conversation = ctx.trajectory;
    const ordered = [...conversation.events].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));

    // (1) Identical tool operations grouped by tool + stable arguments.
    const opGroups = collectOperationGroups(ordered);

    // (2) Blind run: consecutive calls whose result is an unobserved placeholder.
    const blind = collectBlindRun(ctx, ordered);

    let bestOp: RepeatGroup | null = null;
    for (const group of opGroups.values()) {
      const threshold = isNavigationOperation(group, ctx.env.lexicon)
        ? MIN_REPEATED_NAVIGATION_OPERATIONS
        : MIN_REPEATED_OPERATIONS;
      if (
        group.nodes.length >= threshold &&
        (!bestOp || group.nodes.length > bestOp.nodes.length)
      ) {
        bestOp = group;
      }
    }
    const blindOk = blind.nodes.length >= MIN_CONSECUTIVE_UNOBSERVED_RESULTS;

    // One finding per conversation: blind run preferred, else the strongest
    // identical-operation group.
    const chosen: RepeatGroup | null = blindOk ? blind : bestOp;
    if (!chosen || chosen.nodes.length === 0) return [];

    const count = chosen.nodes.length;
    const isBlind = chosen.kind === 'blind';
    const firstOccurrence = chosen.nodes[0]!;
    const lastOccurrence = chosen.nodes[count - 1]!;
    const representative = representativeEvent(chosen.nodes) ?? firstOccurrence;

    // Order evidence: anchor first, then the loop's two span boundaries, then
    // the interior members. Gold anchors for a loop land at different places
    // across cases, so the anchor plus both boundaries are the key locations.
    const middleNodes = chosen.nodes.filter(
      (node) => node !== representative && node !== firstOccurrence && node !== lastOccurrence,
    );
    const orderedNodes: DiagnosticTrajectoryEvent[] = [representative];
    if (firstOccurrence !== representative) orderedNodes.push(firstOccurrence);
    if (lastOccurrence !== representative && lastOccurrence !== firstOccurrence) {
      orderedNodes.push(lastOccurrence);
    }
    orderedNodes.push(...middleNodes);

    // Structural recovery over the whole conversation. Only an explicit
    // `ok`-status later node (same-tool success / verification / alternative
    // path) counts as recovery — a loop's own next iteration whose result the
    // prose lexicon happens to read as "fine" is still looping, not convergence,
    // so no prose-success lexicon is consulted here. The objective gate
    // suppresses loops that demonstrably converged.
    const recovery = assessRecovery(representative, { trajectory: conversation });

    return [
      buildObservation(conversation, {
        detectorKey: repeatedIdenticalOperationDetector.key,
        categoryKey: repeatedIdenticalOperationDetector.findingType,
        stage: repeatedIdenticalOperationDetector.stage,
        signature: signatureToken(isBlind ? 'blind_unobserved_run' : 'repeated_operation'),
        severity: 'medium',
        title: isBlind
          ? 'Agent repeated operations with no usable result'
          : `Agent repeated the same ${chosen.tool ?? 'tool'} operation without progress`,
        summary: isBlind
          ? `${count} consecutive operations returned no usable observation, indicating a blind loop.`
          : `The same ${chosen.tool ?? 'tool'} operation was repeated ${count} times without converging.`,
        basis: isBlind
          ? `${count} consecutive tool calls each returned a result the deployment's text export could not observe, so the agent kept acting without usable feedback.`
          : `${count} identical ${chosen.tool ?? 'tool'} calls (same committed arguments) did not change the outcome, so the agent was not incorporating the result.`,
        evidenceRefs: orderedNodes.map((node) => eventRef(conversation, node)),
        anchorNode: representative,
        recovered: recovery.recovered,
        metadata: {
          repeatedCount: count,
          loopKind: isBlind ? 'blind_unobserved_run' : 'repeated_operation',
          recoveryType: recovery.recoveryType,
        },
      }),
    ];
  },
};

/** Group tool_call events by tool + stable serialized arguments. */
function collectOperationGroups(
  ordered: readonly DiagnosticTrajectoryEvent[],
): Map<string, RepeatGroup> {
  const groups = new Map<string, RepeatGroup>();
  for (const event of ordered) {
    if (event.kind !== 'tool_call') continue;
    const key = (event.toolName ?? '?') + '|' + stableArguments(event.toolArguments);
    const group = groups.get(key) ?? {
      tool: event.toolName,
      nodes: [],
      kind: 'operation' as const,
    };
    group.nodes.push(event);
    groups.set(key, group);
  }
  return groups;
}

/** Longest run of consecutive tool calls whose result is an unobserved placeholder. */
function collectBlindRun(
  ctx: DetectorContext,
  ordered: readonly DiagnosticTrajectoryEvent[],
): RepeatGroup {
  const resultByCall = new Map<string, DiagnosticTrajectoryEvent>();
  for (const event of ordered) {
    if (event.kind === 'tool_result' && event.toolCallId) resultByCall.set(event.toolCallId, event);
  }
  const empty: () => RepeatGroup = () => ({ tool: null, nodes: [], kind: 'blind' as const });
  let best = empty();
  let current = empty();
  for (const event of ordered) {
    if (event.kind !== 'tool_call') continue;
    const result = event.toolCallId ? resultByCall.get(event.toolCallId) : undefined;
    const unobserved =
      result !== undefined &&
      result !== null &&
      ctx.env.lexicon.matches('runtimeUnobservedResult', result.content ?? '');
    if (unobserved) {
      current.tool = event.toolName;
      current.nodes.push(event);
      if (current.nodes.length > best.nodes.length) {
        best = { ...current, nodes: [...current.nodes] };
      }
    } else {
      current = empty();
    }
  }
  return best;
}

/**
 * Navigation/environment commands (text-game / embodied control such as
 * "go north", "examine the box") use the lower repetition bar. The decision is
 * based on the committed operation's leading environment verb, matched through
 * the injectable lexicon — never a benchmark-specific tool-name whitelist.
 */
function navigationOperationText(group: RepeatGroup): string {
  const rep = group.nodes[0];
  const args = rep?.toolArguments as Record<string, unknown> | null | undefined;
  if (args && typeof args === 'object' && !Array.isArray(args)) {
    for (const key of ['command', 'action', 'cmd', 'input', 'statement', 'query']) {
      const value = args[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
  }
  return '';
}

function isNavigationOperation(
  group: RepeatGroup,
  lexicon: import('../../lexicon/types.js').CompiledLexicon,
): boolean {
  const operation = navigationOperationText(group);
  return operation !== '' && lexicon.matches('environmentNavigationAction', operation);
}

/** Stable JSON serialization of tool arguments for operation grouping. */
function stableArguments(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableArguments).join(',') + ']';
  const record = value as Record<string, unknown>;
  return (
    '{' +
    Object.keys(record)
      .sort()
      .map((key) => JSON.stringify(key) + ':' + stableArguments(record[key]))
      .join(',') +
    '}'
  );
}
