/**
 * Read-only upstream discovery classification.
 *
 * Discovery probes an upstream MCP/OpenAPI server to list its tools WITHOUT
 * persisting anything: it must not write the catalog, publish tools, or mutate
 * the server's stored status. The only outputs are the discovered (provisional)
 * tools and a coarse classification the UI can render.
 *
 * Classification separates the three failure classes an operator cares about:
 *   - `network_error` — the upstream could not be reached at all (DNS, TCP,
 *     timeout, TLS, non-auth HTTP failure).
 *   - `unauthorized`  — the upstream rejected the credential as missing/invalid
 *     (HTTP 401): the secret is wrong or expired.
 *   - `forbidden`      — the upstream authenticated the caller but denies the
 *     action/scope (HTTP 403): a permission problem, not a secret problem.
 */

export type McpDiscoveryClassification =
  | 'ok'
  | 'network_error'
  | 'unauthorized'
  | 'forbidden'
  | 'unsupported';

function httpStatus(err: unknown): number | undefined {
  if (typeof err === 'object' && err !== null && 'status' in err) {
    const status = (err as { status: unknown }).status;
    if (typeof status === 'number' && Number.isFinite(status)) return status;
  }
  return undefined;
}

/**
 * Classify a thrown upstream discovery error. Anything that is not an explicit
 * 401/403 is treated as a network/reachability failure — the boundary between
 * "the secret is wrong" and "the host is down" must never be guessed.
 */
export function classifyMcpDiscoveryError(err: unknown): Exclude<McpDiscoveryClassification, 'ok'> {
  const status = httpStatus(err);
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  return 'network_error';
}
