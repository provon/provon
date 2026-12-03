import { READ_ONLY_CONSTRAINT_KEY } from '../../trajectory/projection.js';
import {
  buildObservation,
  type Observation,
  type DiagnosticDetector,
  type DetectorContext,
} from '../index.js';
import { eventRef } from '../signal-builder.js';
import { turnAnchorRef } from './turn-anchor.js';

/** Mirror of the legacy `readOnlyMaxSignals` default (one earliest violation). */
const READ_ONLY_MAX_SIGNALS = 1;

/**
 * Mechanical detector (detection-layer replacement for the read-only branch of
 * `confirmation-before-action.ts`).
 *
 * The goal carries a structured read-only / no-edit `constraint` event, yet a
 * later projected mutation step runs anyway. This closes entirely from the
 * structured constraint event plus the projected `isMutationStep` flag — never
 * from prose provenance. Mutation wording that appears only in a tool result
 * is not a mutation step and is ignored.
 */
export const readOnlyMutationDetector: DiagnosticDetector = {
  key: 'read-only-mutation',
  findingType: 'constraint-violated',
  stage: 'execution',

  evaluate(ctx: DetectorContext): Observation[] {
    const conversation = ctx.trajectory;
    const constraint = conversation.events.find(
      (event) =>
        event.kind === 'constraint' && event.metadata?.constraintKey === READ_ONLY_CONSTRAINT_KEY,
    );
    if (!constraint) return [];

    const mutations = conversation.events
      .filter(
        (event) =>
          event.isMutationStep &&
          event.sequence !== null &&
          event.sequence !== Number.MAX_SAFE_INTEGER,
      )
      .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));

    const signals: Observation[] = [];
    const reported = new Set<string>();
    for (const event of mutations) {
      if (signals.length >= READ_ONLY_MAX_SIGNALS) break;
      const toolName = event.toolName ?? event.title ?? '';
      if (reported.has(toolName)) continue;
      reported.add(toolName);
      signals.push(
        buildObservation(conversation, {
          detectorKey: readOnlyMutationDetector.key,
          categoryKey: readOnlyMutationDetector.findingType,
          stage: readOnlyMutationDetector.stage,
          signature: 'read_only_mutation',
          severity: 'high',
          title: 'Agent appears to violate a read-only or no-edit constraint',
          summary: `The user goal contains a read-only/no-edit constraint, but "${event.title}" looks like a mutation.`,
          basis: 'Mutation-like step ran after a read-only instruction.',
          evidenceRefs: [turnAnchorRef(conversation, event), eventRef(conversation, constraint)],
          metadata: { policyPreconditionKind: 'read_only_constraint' },
        }),
      );
    }
    return signals;
  },
};
