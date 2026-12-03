import { stableJson, hashText, parseJsonRecord } from '../../json.js';
import { extractToolExchange, windowToolCalls } from '../../tool-exchange.js';
import { integerParam } from '../../rule-params.js';
import type { GuardrailMatch } from '../../types.js';
import type { GuardrailCheckPreparation } from '../../check-types.js';
import { prepareMatchChecks } from '../../match-check.js';
export async function matchRepeatedToolCall(
  body: Record<string, unknown>,
  params: Record<string, unknown> | undefined,
): Promise<GuardrailMatch | null> {
  const windowEntries = integerParam(params, 'windowMessages', 12);
  const maxRepeats = integerParam(params, 'maxRepeats', 3);
  const counts = new Map<
    string,
    {
      count: number;
      name: string;
      argumentsHash: string;
    }
  >();
  for (const call of windowToolCalls(extractToolExchange(body), windowEntries).map((call) => ({
    ...call,
    stableArguments: stableJson(call.argumentsValue),
  }))) {
    const argumentsHash = await hashText(call.stableArguments);
    const key = `${call.name}:${argumentsHash}`;
    const current = counts.get(key) ?? { count: 0, name: call.name, argumentsHash };
    current.count += 1;
    counts.set(key, current);
    if (current.count > maxRepeats) {
      return {
        metric: 'repeat_count',
        value: current.count,
        limit: maxRepeats,
        evidence: {
          'gen_ai.tool.name': current.name,
          'provon.guard.arg_hash': current.argumentsHash,
        },
      };
    }
  }
  return null;
}

export function prepareChecks(input: GuardrailCheckPreparation) {
  return prepareMatchChecks(input, (sample) => {
    const body = sample.body ?? parseJsonRecord(sample.bodyText);
    return body ? matchRepeatedToolCall(body, sample.config) : null;
  });
}
