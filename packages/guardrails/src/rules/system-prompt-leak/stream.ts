import { matchSystemPromptLeakage } from './match.js';
import { guardrailDecisionFromMatch } from '../../decision.js';
import { configuredGuardrailAction } from '../../rule-params.js';
import type { GuardrailChunkInput, StreamGuardrailOutcome } from '../../stream-types.js';

export async function checkChunk(
  input: GuardrailChunkInput,
): Promise<StreamGuardrailOutcome | null> {
  const action = configuredGuardrailAction(input.plugin.config);
  const match = matchSystemPromptLeakage({
    pluginId: input.plugin.id,
    config: input.plugin.config,
    direction: 'output',
    action,
    bodyText: input.window,
    systemPrompt: input.systemPrompt,
  });
  if (!match) return null;
  return {
    decision: guardrailDecisionFromMatch({
      posture: input.posture,
      pluginId: input.plugin.id,
      direction: 'output',
      effectiveAction: action,
      match,
    }),
    redactedChunkText: null,
    boundaryMatch: false,
  };
}
