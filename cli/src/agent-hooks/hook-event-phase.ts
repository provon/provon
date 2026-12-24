// Classification of the host event token carried by the single hidden runtime
// entry `provon hook invoke <source> <event>`.
//
// One installed Agent Hook registers one synchronous decision event and many
// evidence triggers. Every evidence trigger enters the same trace reconciler;
// the policy only changes detachment and root-span handling.

export type HookPhase = 'decision' | 'evidence';
export type TraceDelivery = 'detached' | 'barrier';
export type TraceRootPolicy = 'normal' | 'force';

export interface HookEventPolicy {
  phase: HookPhase;
  delivery: TraceDelivery;
  root: TraceRootPolicy;
}

const DECISION_PATTERN = /^pretool(?:use)?$/;
const PRE_COMPACT = 'precompact';

const FORCE_ROOT_TOKENS = new Set([
  'stop',
  'stopfailure',
  'sessionend',
  'sessionshutdown',
  'agentsettled',
  'agentstop',
  'sessionidle',
  'turnend',
  'precompact',
  'postcompact',
  'subagentstop',
  'postllmcall',
]);

export function compactHookEvent(event: string | null | undefined): string {
  return (event ?? '')
    .trim()
    .toLowerCase()
    .replace(/[-_.\s]+/g, '');
}

export function hookPhaseForEvent(event: string | null | undefined): HookPhase {
  return DECISION_PATTERN.test(compactHookEvent(event)) ? 'decision' : 'evidence';
}

export function isDecisionHookEvent(event: string | null | undefined): boolean {
  return hookPhaseForEvent(event) === 'decision';
}

export function tracePolicyForEvent(event: string | null | undefined): HookEventPolicy {
  const token = compactHookEvent(event);
  const phase = DECISION_PATTERN.test(token) ? 'decision' : 'evidence';
  if (phase === 'decision') {
    return { phase, delivery: 'detached', root: 'normal' };
  }
  return {
    phase,
    delivery: token === PRE_COMPACT ? 'barrier' : 'detached',
    root: FORCE_ROOT_TOKENS.has(token) ? 'force' : 'normal',
  };
}
