/**
 * How an installed integration consumes project memories.
 *
 * - off:      no memory read path is configured.
 * - mcp:      the agent retrieves memories on demand through the MCP
 *             `search_memories` tool (universal across hosts).
 * - inject:   the hook runtime injects a bounded memory context at session
 *             start for hosts that support an additional-context contract.
 * - both:     MCP retrieval plus automatic injection.
 */
export type MemoryIntegrationMode = 'off' | 'mcp' | 'inject' | 'both';

export const MEMORY_INTEGRATION_MODES: readonly MemoryIntegrationMode[] = [
  'off',
  'mcp',
  'inject',
  'both',
];

export function normalizeMemoryMode(value: string | undefined | null): MemoryIntegrationMode {
  const normalized = String(value ?? '')
    .trim()
    .toLowerCase();
  return (MEMORY_INTEGRATION_MODES as readonly string[]).includes(normalized)
    ? (normalized as MemoryIntegrationMode)
    : 'off';
}

/** Whether the hook runtime should actively inject context for this mode. */
export function memoryInjectionEnabled(mode: MemoryIntegrationMode | undefined): boolean {
  return mode === 'inject' || mode === 'both';
}
