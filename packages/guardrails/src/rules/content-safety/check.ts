import type { GuardrailCheck, GuardrailCheckPreparation } from '../../check-types.js';
import { resolveContentSafetySettings } from './settings.js';
import { latestUserMessageText, evaluateContentSafety } from './text-check.js';
import { ContentSafetyModelChecker } from './model-checker.js';
import { CachingContentSafetyChecker } from './cached-checker.js';
import { defaultCheckerModel } from '../../model-call.js';

export function prepareChecks(input: GuardrailCheckPreparation): GuardrailCheck[] {
  const settings = resolveContentSafetySettings(input.rule.config);
  const audit = input.posture === 'audit' || settings.action === 'audit';
  return [
    {
      rule: input.rule,
      pluginId: input.rule.id,
      execution: 'model',
      audit,
      transforms: false,
      maxBytes: settings.maxSegmentBytes,
      maxMs: settings.maxSegmentDurationMs,
      requiresBufferedOutput: !audit,
      async check(sample, services) {
        const text =
          sample.direction === 'input'
            ? sample.body
              ? latestUserMessageText(sample.body)
              : services.dryRun
                ? sample.bodyText
                : null
            : sample.candidate;
        if (!text) return { status: 'not_evaluated', reason: 'missing_text' };
        const model = settings.model ?? (await defaultCheckerModel(services));
        if (services.dryRun && (!services.invokeModel || !model))
          return { status: 'not_evaluated', reason: 'missing_model' };
        const checker =
          services.invokeModel && model
            ? new CachingContentSafetyChecker(
                new ContentSafetyModelChecker({
                  invokeModel: services.invokeModel,
                  model,
                  maxTokens: settings.maxCheckerOutputTokens,
                }),
                !services.dryRun && settings.caching,
                model,
                services.verdictCache,
                settings.maxCheckerOutputTokens,
                sample.direction,
              )
            : null;
        const timeout = AbortSignal.timeout(settings.checkerTimeoutMs);
        let cached = false;
        const decision = await evaluateContentSafety({
          direction: sample.direction,
          posture: input.posture,
          settings,
          text,
          checker,
          onVerdict: (value) => {
            cached = value;
          },
          signal: services.signal ? AbortSignal.any([services.signal, timeout]) : timeout,
        });
        return { status: 'checked', decisions: decision ? [decision] : [], cached };
      },
    },
  ];
}
