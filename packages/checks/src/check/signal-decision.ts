import type {
  EvaluatedSignal,
  SignalDecision,
  SignalHandoff,
  SignalLeadReason,
  SignalRejectionReason,
  SignalWithholdReason,
} from '../signals/types.js';

/** A signal that resolved into a published Finding. */
export function isConfirmed(assessment: EvaluatedSignal): boolean {
  return assessment.decision.status === 'confirmed';
}

/** A credible but unclosed signal kept visible in the non-scored tier. */
export function isLead(assessment: EvaluatedSignal): boolean {
  return assessment.decision.status === 'lead';
}

export function confirmed(source: 'deterministic' | 'review'): SignalDecision {
  return { status: 'confirmed', source };
}

export function withheld(reason: SignalWithholdReason): SignalDecision {
  return { status: 'withheld', reason };
}

export function lead(reason: SignalLeadReason, handoff?: SignalHandoff): SignalDecision {
  return handoff ? { status: 'lead', reason, handoff } : { status: 'lead', reason };
}

export function rejected(reason: SignalRejectionReason, handoff?: SignalHandoff): SignalDecision {
  return handoff ? { status: 'rejected', reason, handoff } : { status: 'rejected', reason };
}
