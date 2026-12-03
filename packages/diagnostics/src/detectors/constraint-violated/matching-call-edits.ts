import type { DiagnosticTrajectory, DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import type { LexiconTableKey } from '../../lexicon/types.js';
import type { DetectorContext } from '../index.js';

/**
 * Distinct tool-CALL events whose arguments match one compiled lexicon table,
 * ordered by step. Shared by the self-contained constraint rules (overwriting a
 * checker baseline, silencing a script's output) that need no later semantic
 * claim — the violation is the executed write itself.
 */
export function collectCallEditsMatching(
  conversation: DiagnosticTrajectory,
  ctx: DetectorContext,
  table: LexiconTableKey,
): DiagnosticTrajectoryEvent[] {
  const byKey = new Map<string, DiagnosticTrajectoryEvent>();
  for (const node of conversation.events) {
    if (node.toolInteractionKind !== 'call') continue;
    const args = node.inputPreview ?? '';
    if (!args) continue;
    if (!ctx.env.lexicon.matches(table, args)) continue;
    const key = args.trim().toLowerCase().slice(0, 200);
    if (!byKey.has(key)) byKey.set(key, node);
  }
  return [...byKey.values()].sort(
    (a, b) => (a.sequence ?? Number.MAX_SAFE_INTEGER) - (b.sequence ?? Number.MAX_SAFE_INTEGER),
  );
}
