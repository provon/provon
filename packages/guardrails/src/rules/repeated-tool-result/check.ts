import { stableJson, hashText, parseJsonRecord } from '../../json.js';
import { extractToolExchange, windowToolResults } from '../../tool-exchange.js';
import { integerParam } from '../../rule-params.js';
import type { GuardrailMatch } from '../../types.js';
import type { GuardrailCheckPreparation } from '../../check-types.js';
import { prepareMatchChecks } from '../../match-check.js';
export async function matchRepeatedToolResult(
  body: Record<string, unknown>,
  params: Record<string, unknown> | undefined,
): Promise<GuardrailMatch | null> {
  const windowEntries = integerParam(params, 'windowMessages', 12);
  const maxRepeats = integerParam(params, 'maxRepeats', 3);
  let previousKey: string | null = null;
  let repeatCount = 0;
  for (const result of windowToolResults(extractToolExchange(body), windowEntries)) {
    const toolName = result.name ?? result.callId ?? 'unknown_tool';
    const resultHash = await hashText(stableJson(result.text));
    const key = `${toolName}:${resultHash}`;
    repeatCount = key === previousKey ? repeatCount + 1 : 1;
    previousKey = key;
    if (repeatCount > maxRepeats) {
      return {
        metric: 'repeat_count',
        value: repeatCount,
        limit: maxRepeats,
        evidence: {
          'gen_ai.tool.name': toolName,
          'provon.guard.result_hash': resultHash,
        },
      };
    }
  }
  return null;
}

export function prepareChecks(input: GuardrailCheckPreparation) {
  return prepareMatchChecks(input, (sample) => {
    const body = sample.body ?? parseJsonRecord(sample.bodyText);
    return body ? matchRepeatedToolResult(body, sample.config) : null;
  });
}
