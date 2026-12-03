import type {
  GuardrailCheck,
  GuardrailCheckPreparation,
  GuardrailCheckResult,
  GuardrailSample,
} from './check-types.js';
import { mapJsonStrings } from './json-strings.js';
import type { GuardrailMatch } from './types.js';
import type { GuardrailScanInput } from './scan-input.js';
import { configuredGuardrailAction } from './rule-params.js';
import { guardrailDecisionFromMatch } from './decision.js';
import { segmentBufferLimits } from './output-buffering.js';
import { redactionModeUsesKey } from './sensitive/redaction-mode.js';

/** One-shot match-to-decision conversion; no rule registration or execution loop. */
export function prepareMatchChecks(
  input: GuardrailCheckPreparation,
  match: (sample: GuardrailScanInput) => GuardrailMatch | null | Promise<GuardrailMatch | null>,
): GuardrailCheck[] {
  const action = configuredGuardrailAction(input.rule.config);
  return [
    {
      rule: input.rule,
      pluginId: input.rule.id,
      execution: 'immediate',
      audit: input.mode === 'audit' || action === 'audit',
      transforms: action === 'transform',
      ...segmentBufferLimits([input.rule]),
      requiresBufferedOutput:
        input.mode === 'enforce' && input.rule.config?.streamMode === 'segment',
      async check(sample: GuardrailSample): Promise<GuardrailCheckResult> {
        const content = sample.direction === 'output' ? sample.content : undefined;
        if (content) {
          if (!content.length) return { status: 'not_evaluated', reason: 'missing_text' };
          const decisions = [];
          for (const item of content) {
            const scanValue = async (text: string, path: string) => {
              const found = await match({
                pluginId: input.rule.id,
                config: input.rule.config,
                direction: 'output',
                action,
                bodyText: text,
                ...(sample.vault && input.mode === 'enforce' && action === 'transform'
                  ? { vault: sample.vault }
                  : {}),
                valueReplacer: sample.valueReplacer,
                systemPrompt: sample.direction === 'output' ? sample.systemPrompt : undefined,
              });
              if (!found) return null;
              return {
                ...guardrailDecisionFromMatch({
                  config: { mode: input.mode },
                  pluginId: input.rule.id,
                  direction: 'output',
                  effectiveAction: action,
                  match: found,
                }),
                location: { ...found.location, path },
              };
            };
            if (item.kind === 'tool_arguments') {
              let parsed: unknown;
              try {
                parsed = JSON.parse(item.text);
              } catch {
                parsed = undefined;
              }
              if (parsed !== undefined) {
                const before = decisions.length;
                const rewritten = JSON.stringify(
                  await mapJsonStrings(parsed, item.location.path, async (text, location) => {
                    const decision = await scanValue(text, location.path);
                    if (decision) decisions.push(decision);
                    return decision?.action === 'transform'
                      ? (decision.replacementBodyText ?? text)
                      : text;
                  }),
                );
                if (rewritten !== JSON.stringify(parsed)) {
                  const transform = decisions.slice(before).find((d) => d.action === 'transform');
                  if (transform)
                    transform.replacementContent = { path: item.location.path, text: rewritten };
                }
                continue;
              }
            }
            const decision = await scanValue(item.text, item.location.path);
            if (decision) {
              if (decision.action === 'transform' && decision.replacementBodyText !== undefined)
                decision.replacementContent = {
                  path: item.location.path,
                  text: decision.replacementBodyText,
                };
              decisions.push(decision);
            }
          }
          return { status: 'checked', decisions };
        }
        const found = await match({
          pluginId: input.rule.id,
          config: input.rule.config,
          direction: sample.direction,
          action,
          bodyText:
            sample.direction === 'output' && sample.bufferedStream
              ? sample.candidate
              : sample.bodyText,
          ...(sample.direction === 'input' ? { body: sample.body } : {}),
          ...(sample.vault && input.mode === 'enforce' && action === 'transform'
            ? { vault: sample.vault }
            : {}),
          ...(sample.valueReplacer && redactionModeUsesKey(input.rule.config)
            ? { valueReplacer: sample.valueReplacer }
            : {}),
          ...(sample.direction === 'output' && sample.systemPrompt
            ? { systemPrompt: sample.systemPrompt }
            : {}),
        });
        return {
          status: 'checked',
          decisions: found
            ? [
                guardrailDecisionFromMatch({
                  config: { mode: input.mode },
                  pluginId: input.rule.id,
                  direction: sample.direction,
                  effectiveAction: action,
                  match: found,
                }),
              ]
            : [],
        };
      },
    },
  ];
}
