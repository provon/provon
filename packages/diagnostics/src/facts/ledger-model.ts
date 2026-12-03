/**
 * The thin conversation ledger built once per diagnosis and read by every
 * detector. It holds only what live consumers actually read:
 *
 *  - `facts` — the paired tool operations / claims / preconditions extracted
 *    deterministically from the trajectory (count/precondition/proof consumers
 *    read `facts.operations` directly);
 *  - `outcomeStatusContradictions` — proven claim-vs-authoritative-read status
 *    collisions (the central tool-result-misread source).
 *
 * The former six-segment append-only ledger (goal/plan/action/result/claim/
 * verification rows), its state-diff / mechanical-proof / counterevidence-gate
 * machinery and shadow telemetry were removed: they fed only a handful of
 * never- or rarely-firing lexical detectors and produced zero confirmed value
 * beyond the single mechanical plan gap the plan-step detector now derives
 * straight from the delegated-lifecycle reconstruction.
 */
import type { ConversationFacts } from './types.js';
import type { OutcomeStatusContradiction } from './outcome-status.js';

export interface Ledger {
  conversationId: string;
  facts: ConversationFacts;
  outcomeStatusContradictions: readonly OutcomeStatusContradiction[];
}
