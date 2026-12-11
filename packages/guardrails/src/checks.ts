import type { GuardrailCheck, GuardrailCheckPreparation } from './check-types.js';
import { supportsGuardrailDirection } from './catalog.js';
import { prepareChecks as pii } from './rules/pii/check.js';
import { prepareChecks as secretLeak } from './rules/secret-leak/check.js';
import { prepareChecks as estimatedInputTokens } from './rules/estimated-input-tokens/check.js';
import { prepareChecks as messageHistorySize } from './rules/message-history-size/check.js';
import { prepareChecks as maxCompletionTokens } from './rules/max-completion-tokens/check.js';
import { prepareChecks as sameToolCall } from './rules/same-tool-call/check.js';
import { prepareChecks as repeatedToolResult } from './rules/repeated-tool-result/check.js';
import { prepareChecks as toolErrorLoop } from './rules/tool-error-loop/check.js';
import { prepareChecks as toolCallDenylist } from './rules/tool-call-denylist/check.js';
import { prepareChecks as actionAuthorization } from './rules/action-authorization/check.js';
import { prepareChecks as wordList } from './rules/word-list/check.js';
import { prepareChecks as systemPromptLeak } from './rules/system-prompt-leak/check.js';
import { prepareChecks as semantic } from './rules/semantic/check.js';
import { prepareChecks as injection } from './rules/injection/check.js';
import { prepareChecks as structuredOutput } from './rules/structured-output/check.js';
import { prepareChecks as toolArguments } from './rules/tool-arguments/check.js';
import { prepareChecks as contentSafety } from './rules/content-safety/check.js';

/** Explicit built-in registration. Catalog stays lightweight and imports no checks. */
const PREPARE_CHECKS: Readonly<
  Record<string, (input: GuardrailCheckPreparation) => GuardrailCheck[]>
> = {
  'provon.guard.pii': pii,
  'provon.guard.secret-leak': secretLeak,
  'provon.guard.estimated-input-tokens': estimatedInputTokens,
  'provon.guard.message-history-size': messageHistorySize,
  'provon.guard.max-completion-tokens': maxCompletionTokens,
  'provon.guard.same-tool-call': sameToolCall,
  'provon.guard.repeated-tool-result': repeatedToolResult,
  'provon.guard.tool-error-loop': toolErrorLoop,
  'provon.guard.tool-call-denylist': toolCallDenylist,
  'provon.guard.action-authorization': actionAuthorization,
  'provon.guard.word-list': wordList,
  'provon.guard.system-prompt-leak': systemPromptLeak,
  'provon.guard.semantic': semantic,
  'provon.guard.injection': injection,
  'provon.guard.content-safety': contentSafety,
  'provon.guard.structured-output': structuredOutput,
  'provon.guard.tool-arguments': toolArguments,
};

export function prepareGuardrailChecks(input: GuardrailCheckPreparation): GuardrailCheck[] {
  if (input.mode === 'off' || !supportsGuardrailDirection(input.rule, input.direction)) return [];
  const prepare = PREPARE_CHECKS[input.rule.id];
  if (!prepare) throw new Error(`Guardrail ${input.rule.id} has no registered check`);
  return prepare(input);
}
