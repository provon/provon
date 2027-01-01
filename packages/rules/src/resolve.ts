import type { RuleCapability } from './capability.js';
import { isActionVerb, type PolicyAction, type Rule } from './rule.js';

export interface BindingResolution {
  capability: RuleCapability;
  compatible: boolean;
  /** Human-readable reasons why the rule cannot run on this binding. */
  reasons: string[];
}

function actionTarget(action: PolicyAction): string | null {
  return 'target' in action && typeof action.target === 'string' ? action.target : null;
}

function actionSupported(capability: RuleCapability, action: PolicyAction): boolean {
  if (!isActionVerb(action.verb)) return false;
  const match = capability.actions.find((candidate) => candidate.verb === action.verb);
  if (!match) return false;
  const target = actionTarget(action);
  if (target === null) return true;
  if (!match.targets || match.targets.length === 0) return true;
  return match.targets.includes(target);
}

/**
 * Resolves every supplied capability against the rule. A binding is compatible
 * only when it supports the trigger and every action, and its timing contract
 * accepts the adjudication failure policy.
 */
export function resolveBindings(
  rule: Rule,
  capabilities: readonly RuleCapability[],
): BindingResolution[] {
  return capabilities.map((capability) => {
    const reasons: string[] = [];

    if (!(capability.triggers as readonly string[]).includes(rule.trigger)) {
      reasons.push(`trigger '${rule.trigger}' is not supported`);
    }

    for (const action of rule.actions) {
      if (!actionSupported(capability, action)) {
        const target = actionTarget(action);
        reasons.push(
          `action '${action.verb}'${target ? ` target '${target}'` : ''} is not supported`,
        );
      }
      if (action.verb === 'enforce' && !capability.synchronous) {
        reasons.push('enforce actions require a synchronous binding');
      }
    }

    if (capability.synchronous && rule.adjudication.failPolicy === 'skip') {
      reasons.push('synchronous bindings cannot skip evaluation failures');
    }

    return { capability, compatible: reasons.length === 0, reasons };
  });
}

export function compatibleBindings(
  rule: Rule,
  capabilities: readonly RuleCapability[],
): RuleCapability[] {
  return resolveBindings(rule, capabilities)
    .filter((resolution) => resolution.compatible)
    .map((resolution) => resolution.capability);
}

export interface RuleValidation {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

/**
 * Structural and binding validation for a rule statement. This does not execute
 * evaluators or validate provider configuration; it only guarantees the rule is
 * expressible against the registered capabilities.
 */
export function validateRule(rule: Rule, capabilities: readonly RuleCapability[]): RuleValidation {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (rule.evaluators.length === 0) {
    warnings.push('rule has no evaluators and will only match by selector');
  }

  const resolutions = resolveBindings(rule, capabilities);
  const compatible = resolutions.filter((resolution) => resolution.compatible);
  if (compatible.length === 0) {
    const reasons = resolutions.flatMap((resolution) => resolution.reasons);
    errors.push(
      `no capability binding supports the rule${reasons.length ? `: ${reasons.join('; ')}` : ''}`,
    );
  }
  if (
    rule.actions.length === 0 &&
    !(
      compatible.length > 0 &&
      compatible.every((resolution) => resolution.capability.actions.length === 0)
    )
  ) {
    errors.push('rule requires at least one action');
  }

  for (const action of rule.actions) {
    if (!isActionVerb(action.verb)) {
      warnings.push(`unrecognized action verb '${action.verb}' is preserved but unroutable`);
    }
  }

  return { valid: errors.length === 0, errors, warnings };
}
