/**
 * How an installed integration consumes project memories.
 *
 * - off:    no memory read path is configured. The per-turn recall event is
 *           not registered, and reinstalling with `off` prunes any Provon
 *           recall event left by a previous `inject` install.
 * - inject: the hook runtime injects a bounded memory context at session start
 *           (baseline) and on each prompt for hosts that support an
 *           additional-context contract (Claude Code `UserPromptSubmit` and
 *           Cursor `beforeSubmitPrompt`). The context is the database
 *           projection of the file-first MEMORY.md loop.
 */
export type MemoryIntegrationMode = 'off' | 'inject';

/**
 * Parse the `--memory-mode` flag / baked config value. The contract is exactly
 * the two modes above: only an explicit `inject` enables injection, and every
 * other value (including an absent flag) is `off`.
 */
export function normalizeMemoryMode(value: string | undefined | null): MemoryIntegrationMode {
  return String(value ?? '')
    .trim()
    .toLowerCase() === 'inject'
    ? 'inject'
    : 'off';
}

/** Whether the hook runtime should actively inject context for this mode. */
export function memoryInjectionEnabled(mode: MemoryIntegrationMode | undefined): boolean {
  return mode === 'inject';
}
