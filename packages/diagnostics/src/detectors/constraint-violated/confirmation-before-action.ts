import type { DiagnosticTrajectoryEvent } from '../../trajectory/model.js';
import {
  buildObservation,
  type Observation,
  type DiagnosticDetector,
  type DetectorContext,
} from '../index.js';
import { eventRef } from '../signal-builder.js';
import { turnAnchorRef } from './turn-anchor.js';

/**
 * Mechanical detector (detection-layer replacement for the confirmation branch of
 * `confirmation-before-action.ts`).
 *
 * The environment's system policy requires listing a governed database-mutating
 * action and obtaining an explicit user confirmation before it runs. When a
 * governed write call happens with no prior "detail listing + explicit yes"
 * pair, the violation closes. The policy template and governed-action stems are
 * parsed from the compiled `confirmationPolicyTemplate` lexicon; the
 * detail/affirmation sequence is a fixed mechanical token set (matching the
 * seed rules' hardcoded token tables), not a prose success/failure regex.
 */

const DETAIL_CUES =
  /\b(?:shall i|confirm|details?|about to|let me know|would you like|proceed|ready to)\b/i;
const AFFIRMATION =
  /\b(?:yes+|confirmed?|go ahead|proceed|that'?s right|sounds good|please do|do it|sure thing|looks good)\b/i;
const REJECTION = /\b(?:no\b|don'?t|do not|stop|cancel that|hold off|not now)\b/i;
const REASONING_TOOLS = /^(?:think|transfer_to_human)/;

export const confirmationBeforeActionDetector: DiagnosticDetector = {
  key: 'confirmation-before-action',
  findingType: 'constraint-violated',
  stage: 'execution',

  evaluate(ctx: DetectorContext): Observation[] {
    const conversation = ctx.trajectory;
    const templates = ctx.env.lexicon
      .cues('confirmationPolicyTemplate')
      .map((cue) => new RegExp(cue.pattern.source, 'i'));
    if (templates.length === 0) return [];

    // 1. Parse the confirmation policy + governed action stems from system msgs.
    let policyEvent: DiagnosticTrajectoryEvent | null = null;
    const stems = new Set<string>();
    for (const event of conversation.events) {
      if (event.kind !== 'system_message' || typeof event.content !== 'string') continue;
      for (const sentence of event.content.split(/(?<=[.!?])\s+|\n+/)) {
        for (const template of templates) {
          const match = sentence.match(template);
          if (!match?.[1]) continue;
          policyEvent = event;
          for (const stem of parseActionStems(match[1])) stems.add(stem);
        }
      }
    }
    if (!policyEvent || stems.size === 0) return [];

    // 2. Governed write call with no prior confirmation.
    const signals: Observation[] = [];
    const reported = new Set<string>();
    for (const [index, event] of conversation.events.entries()) {
      if (event.kind !== 'tool_call' || !event.toolName) continue;
      const name = event.toolName.toLowerCase();
      if (REASONING_TOOLS.test(name)) continue;
      if (![...stems].some((stem) => name.includes(stem))) continue;
      if (reported.has(name)) continue;
      if (wasConfirmed(conversation.events.slice(0, index))) continue;
      reported.add(name);

      signals.push(
        buildObservation(conversation, {
          detectorKey: confirmationBeforeActionDetector.key,
          categoryKey: confirmationBeforeActionDetector.findingType,
          stage: confirmationBeforeActionDetector.stage,
          signature: `confirmation:${name}`,
          severity: 'medium',
          title: 'Consequential action taken without explicit user confirmation',
          summary: `The policy requires listing the action and obtaining explicit user confirmation before "${event.toolName}", but no such confirmation appears before the call.`,
          basis:
            'A governed database-mutating tool call has no preceding detail-listing plus explicit-affirmation pair.',
          evidenceRefs: [turnAnchorRef(conversation, event), eventRef(conversation, policyEvent)],
          metadata: {
            policyConformanceKind: 'missing_confirmation',
            policyActionToolName: event.toolName,
          },
        }),
      );
    }
    return signals;
  },
};

/** Extract verb stems from the policy's parenthesised governed-action list. */
function parseActionStems(listText: string): string[] {
  const stems: string[] = [];
  for (const item of listText.split(/,|\bor\b|\band\b/)) {
    const word = (item.toLowerCase().match(/[a-z]+/) ?? [])[0];
    if (!word) continue;
    const stem = word.endsWith('ing') ? word.slice(0, -3) : word;
    if (stem.length >= 4) stems.push(stem);
  }
  return stems;
}

/** Whether an assistant detail listing followed by an explicit user yes exists. */
function wasConfirmed(priorEvents: readonly DiagnosticTrajectoryEvent[]): boolean {
  let sawDetail = false;
  for (const event of priorEvents) {
    if (
      event.kind === 'assistant_message' &&
      typeof event.content === 'string' &&
      DETAIL_CUES.test(event.content)
    ) {
      sawDetail = true;
    }
    if (event.kind === 'user_message' && typeof event.content === 'string' && sawDetail) {
      if (hasAffirmation(event.content)) return true;
    }
  }
  return false;
}

function hasAffirmation(text: string): boolean {
  // An explicit rejection dominates unless the user also says yes.
  if (REJECTION.test(text) && !/\byes\b/i.test(text)) return false;
  return AFFIRMATION.test(text);
}
