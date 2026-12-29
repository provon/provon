import { validateMemoryContent } from '@provon/memory';
import type { CommandResult } from './dsh-types.js';
import type { ProvonRuntime } from './runtime.js';

export interface ParsedRememberInput {
  content: string;
}

/**
 * Parse `/provon remember <statement>`. The whole input is the statement; there
 * is no category prefix.
 */
export function parseRememberInput(raw: string): ParsedRememberInput | { error: string } {
  const content = raw.trim();
  if (!content) {
    return { error: 'Usage: /provon remember <statement>' };
  }
  const validationError = validateMemoryContent(content);
  if (validationError) return { error: validationError };
  return { content };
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
    await runtime.rememberMemory(parsed);
    return {
      kind: 'success',
      text: 'Remembered in the project memory library. It is shared with the team; the current session keeps its frozen context.',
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
        text: 'No memories in this project yet. Add one with /provon remember <statement>.',
      };
    }
    const lines = memories.map((memory, index) => {
      const content =
        memory.content.length > 140 ? `${memory.content.slice(0, 137)}…` : memory.content;
      return `${index + 1}. ${content}`;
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
