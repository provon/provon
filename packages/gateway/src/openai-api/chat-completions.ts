import { compactObject } from '../http/json.js';

export function openAIStreamChunk(
  state: { id: string; model: string | null; created: number },
  delta: Record<string, unknown>,
  options: {
    index?: number;
    finish_reason?: string | null;
    usage?: Record<string, unknown>;
  } = {},
): string {
  const body = compactObject({
    id: state.id,
    object: 'chat.completion.chunk',
    created: state.created,
    model: state.model,
    choices: [
      compactObject({
        index: options.index ?? 0,
        delta,
        finish_reason: options.finish_reason ?? null,
      }),
    ],
    usage: options.usage && Object.keys(options.usage).length > 0 ? options.usage : undefined,
  });
  return `data: ${JSON.stringify(body)}\n\n`;
}
