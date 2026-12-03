import { guardrailDecisionFromMatch } from '../decision.js';
import { collectSensitiveMatches, type SensitiveMatch } from './matches.js';
import { guardrailMatchFromFindings } from './evaluate.js';
import { redactWithMatches, type MatchReplacement } from './redaction.js';
import type { SensitiveContentKind } from './detectors.js';
import { RedactionTokens } from './redaction-tokens.js';
import { redactionModeOf } from './redaction-mode.js';
import { configuredGuardrailAction, integerParam } from '../rule-params.js';
import type { GuardrailChunkInput, StreamGuardrailOutcome } from '../stream-types.js';
export async function checkChunk(
  input: GuardrailChunkInput,
  kind: SensitiveContentKind,
): Promise<StreamGuardrailOutcome | null> {
  const { config, plugin, window, carryLength } = input;
  const mode = redactionModeOf(plugin.config);
  const replacer =
    mode === 'pseudonymization' && input.valueReplacer ? input.valueReplacer : undefined;
  const redaction: MatchReplacement = { mode, ...(replacer ? { replacer } : {}) };
  // All occurrences, including values already seen: redaction must cover a
  // repeated value in every chunk, while only distinct values drive counts.
  const matches = collectSensitiveMatches(window, kind, plugin.config).filter(
    (entry) => entry.end > carryLength,
  );
  if (matches.length === 0) return null;
  if (replacer) await replacer.prime(matches);
  if (config?.mode === 'enforce' && configuredGuardrailAction(plugin.config) === 'transform') {
    for (const match of matches) input.tokens.tokenFor(match, 'output');
  }
  const owned = input.distinct;
  const fresh = matches.filter(
    (match) => !owned.has(RedactionTokens.key(match.category, match.value)),
  );
  for (const match of matches) {
    owned.add(RedactionTokens.key(match.category, match.value));
  }
  const action = configuredGuardrailAction(plugin.config);
  const limit = integerParam(plugin.config, 'maxAllowedMatches', 0);
  const withinChunk = matches.filter((entry) => entry.start >= carryLength);
  const redactedChunkText =
    config?.mode === 'enforce' && action === 'transform' && withinChunk.length > 0
      ? redactNewChunk(input, matches, redaction)
      : null;
  // No new distinct value in this window: no decision, but a transform rule
  // still has to redact a repeated value appearing in this chunk.
  const boundaryMatch = matches.some(
    (entry) => entry.start < carryLength && entry.end > carryLength,
  );
  if (
    (fresh.length === 0 &&
      !(boundaryMatch && config.mode === 'enforce' && action === 'transform')) ||
    owned.size <= limit
  ) {
    if (redactedChunkText) {
      return { decision: null, redactedChunkText, boundaryMatch: false };
    }
    return null;
  }
  const match = await guardrailMatchFromFindings(kind, matches, limit, undefined, owned.size);
  const decision = guardrailDecisionFromMatch({
    config: config!,
    pluginId: plugin.id,
    direction: 'output',
    effectiveAction: action,
    match,
  });
  return { decision, redactedChunkText, boundaryMatch };
}
function redactNewChunk(
  input: GuardrailChunkInput,
  matches: readonly SensitiveMatch[],
  redaction: MatchReplacement,
): string | null {
  const { chunkText, carryLength } = input;
  const withinChunk = matches
    .filter((entry) => entry.start >= carryLength)
    .map((entry) => ({
      ...entry,
      start: entry.start - carryLength,
      end: entry.end - carryLength,
    }));
  if (withinChunk.length === 0) return null;
  return redactWithMatches(chunkText, withinChunk, input.tokens, 'output', redaction);
}
