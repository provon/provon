import { thresholdOf } from './config.js';
import { leakageSimilarity } from './similarity.js';
import type { GuardrailMatch } from '../../types.js';
import type { GuardrailScanInput } from '../../scan-input.js';
const MIN_PROMPT_CHARS = 8;
export function matchSystemPromptLeakage(input: GuardrailScanInput): GuardrailMatch | null {
  const systemPrompt = input.systemPrompt;
  if (!systemPrompt || systemPrompt.length < MIN_PROMPT_CHARS || !input.bodyText) return null;

  const threshold = thresholdOf(input.config);
  const score = leakageSimilarity(input.bodyText, systemPrompt);
  if (score <= threshold) return null;

  return {
    metric: 'system_prompt_similarity',
    value: score,
    limit: threshold,
    category: 'system_prompt_leak',
    evidence: {
      'provon.guard.match.count': 1,
      'provon.guard.match.category': 'system_prompt_leak',
      'provon.guard.similarity': score,
    },
  };
}
