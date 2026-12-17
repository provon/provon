import { collectWordListMatches } from './matches.js';
import { redactWordList } from './redaction.js';
import { wordListGuardrailMatch } from './match.js';
import { guardrailDecisionFromMatch } from '../../decision.js';
import { configuredGuardrailAction } from '../../rule-params.js';
import type { GuardrailChunkInput, StreamGuardrailOutcome } from '../../stream-types.js';
export async function checkChunk(
  input: GuardrailChunkInput,
): Promise<StreamGuardrailOutcome | null> {
  const { plugin, window, chunkText, carryLength } = input;
  const matches = collectWordListMatches(window, plugin.config).filter(
    (entry) => entry.end > carryLength,
  );
  if (matches.length === 0) return null;
  const owned = input.distinct;
  const fresh = matches.filter((match) => !owned.has(`banned_word:${match.value}`));
  for (const match of matches) owned.add(`banned_word:${match.value}`);
  const action = configuredGuardrailAction(plugin.config);
  // Audit posture records the hit but leaves wire bytes untouched.
  const transforms = input.posture === 'enforce' && action === 'transform';
  const withinChunk = matches.filter((entry) => entry.start >= carryLength);
  const redactedChunkText =
    transforms && withinChunk.length > 0
      ? redactWordList(
          chunkText,
          withinChunk.map((entry) => ({
            ...entry,
            start: entry.start - carryLength,
            end: entry.end - carryLength,
          })),
        )
      : null;
  const boundaryMatch = matches.some(
    (entry) => entry.start < carryLength && entry.end > carryLength,
  );
  if (fresh.length === 0 && !(boundaryMatch && transforms)) {
    return redactedChunkText ? { decision: null, redactedChunkText, boundaryMatch: false } : null;
  }
  const match = await wordListGuardrailMatch(matches);
  const decision = guardrailDecisionFromMatch({
    posture: input.posture,
    pluginId: plugin.id,
    direction: 'output',
    effectiveAction: action,
    match,
  });
  return {
    decision,
    redactedChunkText,
    boundaryMatch,
  };
}
