import { matchMemoryKindToken, validateMemoryContent, type MemoryKind } from '@provon/memory';
import type { CommandResult } from './dsh-types.js';
import type { ProvonRuntime } from './runtime.js';

export const DEFAULT_REMEMBER_KIND: MemoryKind = 'project_convention';

export interface ParsedRememberInput {
  kind: MemoryKind;
  content: string;
}

/**
 * Parse `/provon remember [kind] <statement>`. The kind is optional; when the
 * first token is not a recognized category key/label it is treated as part of
 * the statement and the default category is used.
 */
export function parseRememberInput(raw: string): ParsedRememberInput | { error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      error:
        'Usage: /provon remember [user_preference|project_convention|architecture_decision|environment_fact|workflow] <statement>',
    };
  }
  const space = trimmed.search(/\s/);
  const first = space === -1 ? trimmed : trimmed.slice(0, space);
  const rest = space === -1 ? '' : trimmed.slice(space + 1).trim();

  const kind = matchMemoryKindToken(first);
  // A recognized category only consumes the token when a statement follows; a
  // bare category word is validated as content below and rejected if too short.
  const resolvedKind = kind ?? DEFAULT_REMEMBER_KIND;
  const content = kind ? rest : trimmed;

  const validationError = validateMemoryContent(content);
  if (validationError) return { error: validationError };
  return { kind: resolvedKind, content };
}

function errorStatus(error: unknown): number | undefined {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
}

function writeError(error: unknown): string {
  const status = errorStatus(error);
  if (status === 403) {
    return 'The project API key lacks memory:write, so memories cannot be changed.';
  }
  if (status === 401) {
    return 'The project API key was rejected (401).';
  }
  return error instanceof Error ? error.message : String(error);
}

/** Add a statement to the shared project memory library. */
export async function runRememberCommand(
  runtime: ProvonRuntime,
  rawInput: string,
): Promise<CommandResult> {
  if (runtime.config.memoryMode === 'off') {
    return {
      kind: 'error',
      text: 'Memory is disabled (memoryMode=off). Set memoryMode to inject in Settings → Plugins → Provon to manage memories.',
    };
  }

  const parsed = parseRememberInput(rawInput);
  if ('error' in parsed) return { kind: 'error', text: parsed.error };

  try {
    const memory = await runtime.rememberMemory(parsed);
    return {
      kind: 'success',
      text: `Remembered [${memory.kind}] in the project memory library. It is shared with the team; the current session keeps its frozen context.`,
    };
  } catch (error) {
    return { kind: 'error', text: `Could not add memory: ${writeError(error)}` };
  }
}

/** List the project's active memories, numbered for forget. */
export async function runMemoryListCommand(runtime: ProvonRuntime): Promise<CommandResult> {
  try {
    const memories = await runtime.listMemories();
    if (memories.length === 0) {
      return {
        kind: 'success',
        text: 'No memories in this project yet. Add one with /provon remember [kind] <statement>.',
      };
    }
    const lines = memories.map((memory, index) => {
      const content =
        memory.content.length > 140 ? `${memory.content.slice(0, 137)}…` : memory.content;
      return `${index + 1}. [${memory.kind}] ${content}`;
    });
    return {
      kind: 'success',
      text: `${memories.length} project memor${memories.length === 1 ? 'y' : 'ies'}:\n${lines.join('\n')}\nUse /provon forget <number> to delete one for the team.`,
    };
  } catch (error) {
    return { kind: 'error', text: `Could not list memories: ${writeError(error)}` };
  }
}

/** Delete one numbered memory from the shared project library. */
export async function runMemoryForgetCommand(
  runtime: ProvonRuntime,
  selector: string,
): Promise<CommandResult> {
  const selectorToken = selector.trim().split(/\s+/)[0] ?? '';
  const index = Number.parseInt(selectorToken, 10);
  if (!/^\d+$/.test(selectorToken) || !Number.isInteger(index) || index < 1) {
    return {
      kind: 'error',
      text: 'Usage: /provon forget <number> (run /provon memories to list numbers).',
    };
  }

  try {
    const memories = await runtime.listMemories();
    const target = memories[index - 1];
    if (!target) {
      return {
        kind: 'error',
        text: `No memory #${index}. Run /provon memories to see the valid range.`,
      };
    }
    await runtime.forgetMemory(target.id);
    return {
      kind: 'success',
      text: `Deleted memory #${index} from the project memory library. It is removed for everyone.`,
    };
  } catch (error) {
    return { kind: 'error', text: `Could not delete memory: ${writeError(error)}` };
  }
}
