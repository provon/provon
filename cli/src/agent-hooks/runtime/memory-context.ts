import { debugLog, type ResolvedTraceTarget } from './identity.js';

/**
 * Automatic memory injection for context-producing hook events. The server
 * returns a bounded, already-framed context block from project memories. This
 * module only fetches and renders it into the host-specific stdout contract;
 * it is best-effort and never blocks the agent on failure.
 */

const CONTEXT_TIMEOUT_MS = 4_000;

function apiBase(apiUrl: string): string {
  return apiUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
}

export type MemoryContextLayer = 'baseline' | 'recall';

export async function fetchMemoryContext(
  target: ResolvedTraceTarget,
  query?: string,
  timeoutMs: number = CONTEXT_TIMEOUT_MS,
  layer: MemoryContextLayer = 'recall',
): Promise<string | null> {
  if (!target.projectId || !target.apiKey) return null;
  const params = new URLSearchParams({ layer });
  // The stable session-start baseline is budgeted server-side; per-turn recall
  // stays lean and query biased.
  if (layer === 'recall') params.set('limit', '8');
  if (query?.trim()) params.set('q', query.trim().slice(0, 200));
  const url = `${apiBase(target.apiUrl)}/v1/projects/${encodeURIComponent(
    target.projectId,
  )}/memories/context?${params.toString()}`;
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${target.apiKey}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      debugLog(`memory-context: ${response.status} from ${target.apiUrl}`);
      return null;
    }
    const body = (await response.json()) as { context?: unknown };
    return typeof body.context === 'string' && body.context.trim() ? body.context : null;
  } catch (error) {
    debugLog(`memory-context: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}
