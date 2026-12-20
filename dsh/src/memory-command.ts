import { matchMemoryKindToken, validateMemoryContent, type MemoryKind } from '@provon/memory';
import type { CommandResult } from './dsh-types.js';
import type { ProvonRuntime } from './runtime.js';
import type { MemorySyncOutcome } from './memory-sync-engine.js';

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

function syncNotice(sync: MemorySyncOutcome | null | undefined): string {
  if (!sync) return '';
  if (sync.unauthorized) {
    return ' DB sync failed: the project API key was rejected (401); the memory stays local.';
  }
  if (sync.pushForbidden) {
    return ' DB sync skipped: the project key lacks memory:write (local MEMORY.md only).';
  }
  if (sync.error) {
    return ` DB sync did not complete: ${sync.error} (the memory is saved locally).`;
  }
  const parts: string[] = [];
  if (sync.pushed > 0)
    parts.push(`synced ${sync.pushed} entr${sync.pushed === 1 ? 'y' : 'ies'} to the project store`);
  if (sync.pulled > 0)
    parts.push(`pulled ${sync.pulled} remote entr${sync.pulled === 1 ? 'y' : 'ies'}`);
  if (sync.skippedInvalid > 0) {
    parts.push(
      `${sync.skippedInvalid} malformed local entr${sync.skippedInvalid === 1 ? 'y was' : 'ies were'} not pushed`,
    );
  }
  return parts.length > 0 ? ` ${parts.join('; ')}.` : '';
}

/** Execute the explicit write against the session's MEMORY.md. */
export async function runRememberCommand(
  runtime: ProvonRuntime,
  sessionId: string | undefined,
  rawInput: string,
): Promise<CommandResult> {
  if (runtime.config.memoryMode === 'off') {
    return {
      kind: 'error',
      text: 'Memory is disabled (memoryMode=off). Set memoryMode to inject in Settings → Plugins → Provon to remember.',
    };
  }

  const parsed = parseRememberInput(rawInput);
  if ('error' in parsed) return { kind: 'error', text: parsed.error };

  try {
    const result = await runtime.rememberMemory(sessionId, parsed);
    if (result.blockedByTombstone) {
      return {
        kind: 'error',
        text: 'This exact memory was globally deleted and cannot be re-added with the same wording. Reword it, or restore it in the Provon Workbench.',
      };
    }
    const verb = result.duplicate ? 'Refreshed' : 'Remembered';
    const scope =
      ' The current session keeps its frozen snapshot; this is available in new sessions.';
    return {
      kind: 'success',
      text: `${verb} [${parsed.kind}] in ${result.path}.${scope}${syncNotice(result.sync)}`,
    };
  } catch (error) {
    return {
      kind: 'error',
      text: `Could not write MEMORY.md: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** List the parsed memories in the session document, numbered for forget. */
export async function runMemoryListCommand(
  runtime: ProvonRuntime,
  sessionId: string | undefined,
): Promise<CommandResult> {
  try {
    const { filePath, entries } = await runtime.listMemories(sessionId);
    if (entries.length === 0) {
      return {
        kind: 'success',
        text: `No memories in ${filePath} yet. Add one with /provon remember [kind] <statement>.`,
      };
    }
    const lines = entries.map((entry, index) => {
      const content =
        entry.content.length > 140 ? `${entry.content.slice(0, 137)}…` : entry.content;
      return `${index + 1}. [${entry.kind}] ${content}`;
    });
    return {
      kind: 'success',
      text: `${entries.length} memor${entries.length === 1 ? 'y' : 'ies'} in ${filePath}:\n${lines.join('\n')}\nUse /provon forget <number> to remove one locally.`,
    };
  } catch (error) {
    return {
      kind: 'error',
      text: `Could not read MEMORY.md: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** Remove a numbered entry (index from `/provon memories`). `--global` deletes the shared row too. */
export async function runMemoryForgetCommand(
  runtime: ProvonRuntime,
  sessionId: string | undefined,
  selector: string,
): Promise<CommandResult> {
  const tokens = selector.trim().split(/\s+/).filter(Boolean);
  const selectorToken = tokens[0] ?? '';
  const global = tokens
    .slice(1)
    .some((flag) => flag === '--global' || flag === '--all' || flag === '-g');
  const index = Number.parseInt(selectorToken, 10);
  if (!/^\d+$/.test(selectorToken) || !Number.isInteger(index) || index < 1) {
    return {
      kind: 'error',
      text: 'Usage: /provon forget <number> [--global] (run /provon memories to list numbers).',
    };
  }

  try {
    const { entries } = await runtime.listMemories(sessionId);
    const target = entries[index - 1];
    if (!target) {
      return {
        kind: 'error',
        text: `No memory #${index}. Run /provon memories to see the valid range.`,
      };
    }
    const result = await runtime.forgetMemory(sessionId, target.fingerprint, { global });
    if (!result.removed) {
      return { kind: 'error', text: `Memory #${index} was already removed.` };
    }

    if (global) {
      if (result.globalDelete?.resolved) {
        return {
          kind: 'success',
          text: `Globally deleted memory #${index} from the project store and ${result.path}; it cannot be revived by sync or extraction. Other workspaces keep their local copy until they remove it.`,
        };
      }
      return {
        kind: 'success',
        text: `Removed memory #${index} locally from ${result.path}. No active shared row matched, so no server tombstone was written; manage shared rows in the Provon Workbench.`,
      };
    }
    return {
      kind: 'success',
      text: `Removed memory #${index} from ${result.path}. It will not be pulled back into this workspace.${syncNotice(result.sync)} Shared project rows are managed in the Provon Workbench (use --global to delete one).`,
    };
  } catch (error) {
    const status = (error as { status?: number } | null)?.status;
    if (status === 403) {
      return {
        kind: 'error',
        text: 'Global delete failed: the project key lacks memory:write. The local MEMORY.md was not changed. Use /provon forget <number> for a local-only removal.',
      };
    }
    if (status === 401) {
      return {
        kind: 'error',
        text: 'Global delete failed: the project API key was rejected. The local MEMORY.md was not changed.',
      };
    }
    return {
      kind: 'error',
      text: `Could not remove memory: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
