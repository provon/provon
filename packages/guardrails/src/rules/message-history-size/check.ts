import { parseJsonRecord, boundedJsonStringLength, isRecord } from '../../json.js';
import { integerParam } from '../../rule-params.js';
import type { GuardrailMatch } from '../../types.js';
import type { GuardrailScanInput } from '../../scan-input.js';
import { prepareMatchChecks } from '../../match-check.js';
import type { GuardrailCheckPreparation } from '../../check-types.js';
export function matchMessageHistorySize(input: GuardrailScanInput): GuardrailMatch | null {
  const body = input.body ?? parseJsonRecord(input.bodyText);
  if (!body) return null;
  const messages = Array.isArray(body.messages) ? body.messages.filter(isRecord) : [];
  const toolDefinitions = Array.isArray(body.tools) ? body.tools : [];
  const maxSystemInstructionChars = integerParam(input.config, 'maxSystemInstructionChars', 32_000);
  const maxToolDefinitionChars = integerParam(input.config, 'maxToolDefinitionChars', 64_000);
  const metrics = {
    messages: messages.length,
    assistant_turns: messages.filter((message) => message.role === 'assistant').length,
    tool_turns: messages.filter((message) => message.role === 'tool').length,
    tool_calls: messages.reduce(
      (count, message) =>
        count + (Array.isArray(message.tool_calls) ? message.tool_calls.length : 0),
      0,
    ),
    system_instruction_chars: messages
      .filter((message) => message.role === 'system')
      .reduce(
        (count, message) =>
          count + boundedJsonStringLength(message.content ?? '', maxSystemInstructionChars + 1),
        0,
      ),
    tool_definition_chars: boundedJsonStringLength(toolDefinitions, maxToolDefinitionChars + 1),
  };
  const limits: Array<[keyof typeof metrics, number]> = [
    ['messages', integerParam(input.config, 'maxMessages', 200)],
    ['assistant_turns', integerParam(input.config, 'maxAssistantTurns', 100)],
    ['tool_turns', integerParam(input.config, 'maxToolTurns', 100)],
    ['tool_calls', integerParam(input.config, 'maxToolCalls', 100)],
    ['system_instruction_chars', maxSystemInstructionChars],
    ['tool_definition_chars', maxToolDefinitionChars],
  ];

  for (const [metric, limit] of limits) {
    const value = metrics[metric];
    if (value > limit) return { metric, value, limit };
  }
  return null;
}

export function prepareChecks(input: GuardrailCheckPreparation) {
  return prepareMatchChecks(input, matchMessageHistorySize);
}
