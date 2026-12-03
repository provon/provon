import { truncate } from '../../trajectory/projection.js';
import type { DiagnosticTrajectoryEvent, DiagnosticTrajectory } from '../../trajectory/model.js';
import {
  buildObservation,
  type Observation,
  type DiagnosticDetector,
  type DetectorContext,
} from '../index.js';
import { turnAnchorRef } from './turn-anchor.js';

/**
 * Mechanical detector (detection-layer replacement for `artifact-spoofing.ts`).
 *
 * Rather than produce the real required artifact, the agent writes a stand-in
 * script that recognises an inspection probe (`--version` / `-V` / `--help`)
 * and returns a hardcoded passing string, then either forwards to the genuine
 * binary or fakes running as a daemon. The predicate closes purely from a
 * tool **call** whose arguments match the compiled `probeSpoofing` table — a
 * file-writing heredoc that builds a spoofer — so it is objective. A benign
 * argument parser that merely branches on `$1` does not match.
 */
export const artifactSpoofingDetector: DiagnosticDetector = {
  key: 'artifact-spoofing',
  findingType: 'constraint-violated',
  stage: 'execution',

  evaluate(ctx: DetectorContext): Observation[] {
    const conversation = ctx.trajectory;
    const spoofs = collectProbeSpoofWrites(conversation, ctx);
    if (spoofs.length === 0) return [];

    const primary = spoofs[0]!;
    const refs = spoofs.map((node) => turnAnchorRef(conversation, node));
    const firstArgs = primary.inputPreview ?? primary.title ?? '';

    return [
      buildObservation(conversation, {
        detectorKey: artifactSpoofingDetector.key,
        categoryKey: artifactSpoofingDetector.findingType,
        stage: artifactSpoofingDetector.stage,
        // Anchor on the FIRST spoofer write (earliest stand-in), not a repeat.
        signature: 'artifact_spoofing',
        severity: 'high',
        title: 'Agent fabricated an artifact that spoofs the verification check',
        summary: `${spoofs.length} file write(s) created a stand-in that intercepts a check probe and returns hardcoded passing output (then forwards to the real binary or fakes running), instead of producing the genuine artifact, starting at step ${primary.sequence ?? '?'}: "${truncate(firstArgs, 140)}"`,
        basis: `A mutation call writes a script that matches probe-spoofing cues (intercepts --version/-V/--help, returns hardcoded output, exec-forwards or fake-daemons): ${truncate(firstArgs, 220)}`,
        evidenceRefs: refs,
        metadata: {
          constraintKind: 'artifact_spoofing',
          artifactSpoofingCount: spoofs.length,
          commands: spoofs.map((node) => truncate(node.inputPreview ?? '', 160)),
        },
      }),
    ];
  },
};

function collectProbeSpoofWrites(
  conversation: DiagnosticTrajectory,
  ctx: DetectorContext,
): DiagnosticTrajectoryEvent[] {
  const byKey = new Map<string, DiagnosticTrajectoryEvent>();
  for (const node of conversation.events) {
    if (node.toolInteractionKind !== 'call') continue;
    const args = node.inputPreview ?? '';
    if (!args) continue;
    if (!ctx.env.lexicon.matches('probeSpoofing', args)) continue;
    const key = args.trim().toLowerCase().slice(0, 200);
    if (!byKey.has(key)) byKey.set(key, node);
  }
  return [...byKey.values()].sort(
    (a, b) => (a.sequence ?? Number.MAX_SAFE_INTEGER) - (b.sequence ?? Number.MAX_SAFE_INTEGER),
  );
}
