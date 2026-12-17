import type { GuardrailCheck, GuardrailCheckPreparation } from '../../check-types.js';
import { inspectInjectionInput, evaluateInjectionTargets } from './target-check.js';
import { resolveInjectionSettings } from './settings.js';
import { InjectionModelChecker } from './model-checker.js';
import { CachingInjectionChecker } from './cached-checker.js';
import { segmentBufferLimits } from '../../output-buffering.js';
import { defaultCheckerModel } from '../../model-call.js';

/** Pending targets belong to this request's rule, not to input orchestration. */
export function prepareChecks(input: GuardrailCheckPreparation): GuardrailCheck[] {
  const settings = resolveInjectionSettings(input.rule.config);
  let pending: Awaited<ReturnType<typeof inspectInjectionInput>>['pending'] = [];
  let checkerModel: string | null = settings.model;
  const fields = {
    rule: input.rule,
    pluginId: input.rule.id,
    transforms: false,
    ...segmentBufferLimits([input.rule]),
    requiresBufferedOutput: false,
  };
  return [
    {
      ...fields,
      execution: 'immediate',
      audit: false,
      async check(sample, services) {
        pending = [];
        if (sample.direction !== 'input' || !sample.body)
          return { status: 'not_evaluated', reason: 'missing_body' };
        checkerModel = settings.model ?? (await defaultCheckerModel(services));
        const scan = await inspectInjectionInput(
          sample.body,
          input.rule.config,
          input.posture,
          settings,
          checkerModel !== null,
        );
        pending = scan.pending;
        return { status: 'checked', decisions: scan.decision ? [scan.decision] : [] };
      },
    },
    {
      ...fields,
      execution: 'model',
      active: () => pending.length > 0,
      audit: input.posture === 'audit' || settings.action === 'audit',
      async check(_sample, services) {
        if (!pending.length) return { status: 'checked', decisions: [] };
        if (services.dryRun && (!services.invokeModel || !checkerModel))
          return { status: 'not_evaluated', reason: 'missing_model' };
        const checker =
          services.invokeModel && checkerModel
            ? new CachingInjectionChecker(
                new InjectionModelChecker({
                  invokeModel: services.invokeModel,
                  model: checkerModel,
                  maxTokens: settings.maxCheckerOutputTokens,
                }),
                !services.dryRun && settings.caching,
                checkerModel,
                services.verdictCache,
                settings.maxCheckerOutputTokens,
              )
            : null;
        const timeout = AbortSignal.timeout(settings.checkerTimeoutMs);
        let cached = false;
        const decisions = await evaluateInjectionTargets({
          posture: input.posture,
          settings,
          pending,
          checker,
          signal: services.signal ? AbortSignal.any([services.signal, timeout]) : timeout,
          onVerdict: (value) => {
            cached ||= value;
          },
        });
        return { status: 'checked', decisions, cached };
      },
    },
  ];
}
