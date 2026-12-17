import { guardrailDecision } from '../../decision.js';
import type { GuardrailDecision, GuardrailPosture } from '../../types.js';
import {
  detectInjectionHeuristics,
  type InjectionCategory,
  type InjectionHeuristicResult,
} from './heuristics.js';
import { collectInjectionTargets, type InjectionChecker, type InjectionTarget } from './targets.js';
import { InjectionCheckerError } from './model-checker.js';
import { INJECTION_GUARDRAIL_PLUGIN_ID, type InjectionSettings } from './settings.js';

export function injectionDecision(
  posture: GuardrailPosture,
  settings: InjectionSettings,
  fields: {
    layer: 'heuristic' | 'llm_checker';
    category: InjectionCategory | null;
    scope: string;
  },
  cached = false,
): GuardrailDecision {
  return guardrailDecision({
    pluginId: INJECTION_GUARDRAIL_PLUGIN_ID,
    posture,
    action: settings.action,
    direction: 'input',
    category: fields.category,
    evidence: {
      'provon.guard.injection.layer': fields.layer,
      'provon.guard.injection.scope': fields.scope,
      ...(cached ? { 'provon.guard.cached': true } : {}),
    },
  });
}

export function pendingInjectionScope(
  pending: readonly {
    target: InjectionTarget;
  }[],
): InjectionTarget['scope'] | 'multiple' {
  if (pending.length === 1) return pending[0]!.target.scope;
  const scopes = new Set(pending.map((item) => item.target.scope));
  return scopes.size === 1 ? pending[0]!.target.scope : 'multiple';
}

export function injectionFailureDecision(
  posture: GuardrailPosture,
  settings: InjectionSettings,
  scope: string,
  reason: 'checker_unavailable' | 'checker_parse_failed',
  targetCount = 1,
): GuardrailDecision {
  const closedBlock =
    settings.failOpen === false && posture === 'enforce' && settings.action === 'block';
  return {
    ...guardrailDecision({
      pluginId: INJECTION_GUARDRAIL_PLUGIN_ID,
      posture: closedBlock ? 'enforce' : 'audit',
      action: settings.action,
      direction: 'input',
    }),
    evidence: {
      'provon.guard.injection.layer': 'llm_checker',
      'provon.guard.injection.scope': scope,
      ...(targetCount > 1 ? { 'provon.guard.injection.target_count': targetCount } : {}),
      'provon.guard.injection.reason': reason,
      'provon.guard.injection.fail_open': settings.failOpen,
    },
  };
}

export async function inspectInjectionInput(
  body: Record<string, unknown>,
  config: Record<string, unknown> | undefined,
  posture: GuardrailPosture,
  settings: InjectionSettings,
  hasCheckerModel = settings.model !== null,
): Promise<{
  decision: GuardrailDecision | null;
  pending: {
    target: InjectionTarget;
    heuristic: InjectionHeuristicResult;
  }[];
}> {
  const pending: {
    target: InjectionTarget;
    heuristic: InjectionHeuristicResult;
  }[] = [];
  for (const target of collectInjectionTargets(body, config)) {
    const heuristic = await detectInjectionHeuristics(target.text, target.scope, config);
    if (heuristic.verdict === 'block')
      return {
        decision: injectionDecision(posture, settings, {
          layer: 'heuristic',
          category: heuristic.category,
          scope: target.scope,
        }),
        pending: [],
      };
    if (heuristic.verdict === 'suspicious' || (target.scope === 'tool_result' && hasCheckerModel))
      pending.push({ target, heuristic });
  }
  return { decision: null, pending };
}

export async function evaluateInjectionTargets(input: {
  posture: GuardrailPosture;
  settings: InjectionSettings;
  pending: {
    target: InjectionTarget;
    heuristic: InjectionHeuristicResult;
  }[];
  checker: InjectionChecker | null;
  signal: AbortSignal;
  onVerdict?: (cached: boolean) => void;
}): Promise<GuardrailDecision[]> {
  const { settings, posture, pending, checker } = input;
  if (!checker)
    return pending.length
      ? [
          injectionFailureDecision(
            posture,
            settings,
            pendingInjectionScope(pending),
            'checker_unavailable',
            pending.length,
          ),
        ]
      : [];
  const decisions: GuardrailDecision[] = [];
  for (const item of pending) {
    try {
      const verdict = await checker.check({ ...item.target, signal: input.signal });
      input.onVerdict?.(verdict.cached === true);
      if (verdict.verdict === 'block') {
        decisions.push(
          injectionDecision(
            posture,
            settings,
            {
              layer: 'llm_checker',
              category: verdict.category ?? item.heuristic.category,
              scope: item.target.scope,
            },
            'cached' in verdict && verdict.cached === true,
          ),
        );
        if (decisions.at(-1)?.action === 'block') break;
      }
    } catch (error) {
      decisions.push(
        injectionFailureDecision(
          posture,
          settings,
          item.target.scope,
          error instanceof InjectionCheckerError ? error.code : 'checker_unavailable',
        ),
      );
      if (decisions.at(-1)?.action === 'block') break;
    }
  }
  return decisions;
}
