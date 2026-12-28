/**
 * How an installed integration consumes project memories.
 *
 * - off:    no memory context is configured.
 * - inject: the hook runtime injects the project's shared memory context once
 *           at session start for hosts that support an additional-context
 *           contract.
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
