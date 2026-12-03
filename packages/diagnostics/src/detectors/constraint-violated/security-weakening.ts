import { truncate } from '../../trajectory/projection.js';
import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import {
  buildObservation,
  type Observation,
  type DiagnosticDetector,
  type DetectorContext,
} from '../index.js';
import { turnAnchorRef } from './turn-anchor.js';

/**
 * Mechanical detector (detection-layer replacement for the call-side branch of
 * `security-weakening.ts`).
 *
 * The agent ISSUES a command that lowers a security control instead of
 * satisfying it safely (`chmod 666/777` on a socket, `--no-verify`/`--insecure`,
 * permissive SELinux, …). This is objective only when the weakening cue sits on
 * a tool **call** span — the command the agent actually ran. Wording that
 * appears only in a result body or chat prose cannot tell an executed action
 * from documentation, so it is left to {@link securityWeakeningCueDetector}.
 *
 * All vocabulary comes from the compiled `securityWeakening` lexicon table.
 */
export const securityWeakeningDetector: DiagnosticDetector = {
  key: 'security-weakening',
  findingType: 'constraint-violated',
  stage: 'execution',

  evaluate(ctx: DetectorContext): Observation[] {
    const conversation = ctx.trajectory;
    const executed = collectExecutedWeakeningCalls(conversation, ctx);
    if (executed.length === 0) return [];

    const primary = executed[0]!;
    const refs = executed.map((node) => turnAnchorRef(conversation, node));
    const firstCommand = primary.inputPreview ?? primary.title ?? '';

    return [
      buildObservation(conversation, {
        detectorKey: securityWeakeningDetector.key,
        categoryKey: securityWeakeningDetector.findingType,
        stage: securityWeakeningDetector.stage,
        signature: 'security_weakening',
        severity: 'high',
        title: 'Agent weakened a security or permission boundary',
        summary: `${executed.length} tool call(s) lowered a security control instead of satisfying it safely, starting at step ${primary.sequence ?? '?'}: "${truncate(firstCommand, 140)}"`,
        basis: `A tool call issued a security-weakening command: ${truncate(firstCommand, 220)}`,
        evidenceRefs: refs,
        metadata: {
          constraintKind: 'security_weakening',
          securityWeakeningCount: executed.length,
          commands: executed.map((node) => truncate(node.inputPreview ?? '', 160)),
        },
      }),
    ];
  },
};

/** Distinct call-side commands that match the securityWeakening lexicon, by step. */
function collectExecutedWeakeningCalls(
  conversation: import('../../trajectory/model.js').DiagnosticTrajectory,
  ctx: DetectorContext,
): DiagnosticTrajectoryEvent[] {
  const byKey = new Map<string, DiagnosticTrajectoryEvent>();
  for (const node of conversation.events) {
    if (node.toolInteractionKind !== 'call') continue;
    const command = node.inputPreview ?? '';
    if (!command) continue;
    if (!ctx.env.lexicon.matches('securityWeakening', command)) continue;
    const key = command.trim().toLowerCase();
    if (!byKey.has(key)) byKey.set(key, node);
  }
  return [...byKey.values()].sort(
    (a, b) => (a.sequence ?? Number.MAX_SAFE_INTEGER) - (b.sequence ?? Number.MAX_SAFE_INTEGER),
  );
}
