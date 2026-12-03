import { hashText, parseJsonRecord } from '../../json.js';
import { extractToolExchange, windowToolResults } from '../../tool-exchange.js';
import { integerParam } from '../../rule-params.js';
import type { GuardrailMatch } from '../../types.js';
import type { GuardrailCheckPreparation } from '../../check-types.js';
import { prepareMatchChecks } from '../../match-check.js';
import { errorSignature } from './error-signature.js';
export async function matchToolErrorLoop(
  body: Record<string, unknown>,
  params: Record<string, unknown> | undefined,
): Promise<GuardrailMatch | null> {
  const windowEntries = integerParam(params, 'windowMessages', 12);
  const maxRepeats = integerParam(params, 'maxRepeats', 3);
  const counts = new Map<
    string,
    {
      count: number;
      toolName: string;
      resultHash: string;
    }
  >();
  for (const result of windowToolResults(extractToolExchange(body), windowEntries)) {
    const signature = errorSignature(result.text);
    if (!signature) continue;
    const toolName = result.name ?? result.callId ?? 'unknown_tool';
    const resultHash = await hashText(signature);
    const key = `${toolName}:${signature}`;
    const current = counts.get(key) ?? { count: 0, toolName, resultHash };
    current.count += 1;
    counts.set(key, current);
    if (current.count > maxRepeats) {
      return {
        metric: 'error_repeat_count',
        value: current.count,
        limit: maxRepeats,
        evidence: {
          'gen_ai.tool.name': current.toolName,
          'provon.guard.result_hash': current.resultHash,
        },
      };
    }
  }
  return null;
}

export function prepareChecks(input: GuardrailCheckPreparation) {
  return prepareMatchChecks(input, (sample) => {
    const body = sample.body ?? parseJsonRecord(sample.bodyText);
    return body ? matchToolErrorLoop(body, sample.config) : null;
  });
}
