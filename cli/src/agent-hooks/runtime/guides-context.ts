import { debugLog, type ResolvedTraceTarget } from './identity.js';

/**
 * Automatic guide-rule context for session-start hook events. The server
 * renders enabled organization guide rules into one bounded block; this module
 * fetches it best-effort and never blocks the agent on failure.
 */

const CONTEXT_TIMEOUT_MS = 4_000;

function apiBase(apiUrl: string): string {
  return apiUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
}

export async function fetchGuidesContext(
  target: ResolvedTraceTarget,
  timeoutMs: number = CONTEXT_TIMEOUT_MS,
): Promise<string | null> {
  if (!target.apiKey) return null;
  const url = `${apiBase(target.apiUrl)}/v1/guides/context`;
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { authorization: `Bearer ${target.apiKey}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      debugLog(`guides-context: ${response.status} from ${target.apiUrl}`);
      return null;
    }
    const body = (await response.json()) as { context?: unknown };
    return typeof body.context === 'string' && body.context.trim() ? body.context : null;
  } catch (error) {
    debugLog(`guides-context: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}
