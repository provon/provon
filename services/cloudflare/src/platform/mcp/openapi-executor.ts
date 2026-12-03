/**
 * Direct HTTP federation for OpenAPI-sourced MCP tools on the Worker.
 *
 * OpenAPI servers are REST endpoints, not MCP servers, so they are never routed
 * through the MCP client transport. This builds a `fetch` request from the
 * catalog tool's stored method/path, injects the sealed credential server-side,
 * and enforces the outbound safety policy.
 *
 * The policy is evaluated purely from the parsed URL/host string — it never
 * resolves DNS (a Worker has no resolver API and must not depend on one), and
 * it never follows redirects: an attacker-controlled upstream cannot redirect
 * the initial request to an internal address after the host check passes.
 */

import type { McpCallToolOutput, McpUpstreamCredential } from '@provon/mcp/connection-pool';
import type { McpServerRecord } from '@provon/mcp/servers';

const MAX_RESPONSE_BYTES = 1_000_000; // 1 MB
const DEFAULT_TIMEOUT_MS = 30_000;

export interface OpenApiHostPolicy {
  /**
   * Test-only: allow loopback (localhost / 127.x) upstream so Worker fixture
   * tests can bind to the test runner. Production callers must NOT set this.
   */
  readonly allowLoopback?: boolean;
}

/**
 * Decide whether a parsed URL's hostname is safe to call. Exported pure so the
 * SSRF rules can be unit-tested without a fetch.
 */
export function isBlockedUpstreamHost(hostname: string, allowLoopback: boolean): boolean {
  const h = hostname.toLowerCase();
  // Cloud instance metadata endpoints (AWS/GCP/Azure IMDS aliases).
  if (h === 'metadata' || h.endsWith('.metadata')) return true;
  if (h === '169.254.169.254' || h === 'fd00:ec2::254') return true;
  if (h === 'metadata.google.internal') return true;
  if (allowLoopback) return false; // test-only loopback fixture
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  // Block private IPv4 ranges.
  if (/^127\./.test(h)) return true;
  if (/^10\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^172\.(1[6-9]|2[0-9]|3[01])\./.test(h)) return true;
  // Link-local IPv6 / loopback.
  if (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80:')) return true;
  return false;
}

function blocked(message: string): McpCallToolOutput {
  return {
    content: [{ type: 'text', text: message }],
    isError: true,
    rpcErrorCode: -32003,
  };
}

/**
 * Execute an OpenAPI-federated tool call directly via `fetch`.
 *
 * Path parameters in `httpPath` (e.g. `/users/{id}`) are substituted from `args`.
 * Remaining args become query parameters for GET/HEAD, or the JSON body for
 * write methods. The sealed credential is injected as a Bearer token; inbound
 * headers are never forwarded. Redirects are errors, responses are size-bounded.
 */
export async function callWorkerOpenApiTool(
  server: McpServerRecord,
  credential: McpUpstreamCredential,
  httpMethod: string,
  httpPath: string,
  args: unknown,
  options: OpenApiHostPolicy = {},
): Promise<McpCallToolOutput> {
  const allowLoopback = options.allowLoopback ?? false;

  if (!server.baseUrl) {
    return blocked('OpenAPI server has no base URL configured.');
  }

  let url: URL;
  try {
    // OpenAPI operation paths are absolute ("/hello") and the server URL may
    // carry a path prefix ("https://acme.test/api"). `new URL(path, base)` would
    // treat "/hello" as root-relative and drop the prefix, so concatenate the
    // normalized base with the operation path explicitly.
    const base = server.baseUrl.replace(/\/+$/, '');
    const path = httpPath.startsWith('/') ? httpPath : `/${httpPath}`;
    url = new URL(`${base}${path}`);
  } catch {
    return blocked(`Invalid OpenAPI path: ${httpPath}`);
  }

  // Only http(s) upstreams are allowed.
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return blocked(`OpenAPI upstream scheme '${url.protocol}' is not allowed.`);
  }

  if (isBlockedUpstreamHost(url.hostname, allowLoopback)) {
    return blocked(`OpenAPI upstream host '${url.hostname}' is blocked (private network).`);
  }

  // Substitute path parameters from args. URL percent-encodes `{}` in
  // pathname, so decode it back to the raw template before substituting.
  const argRecord = (args ?? {}) as Record<string, unknown>;
  let resolvedPath = decodeURIComponent(url.pathname);
  for (const [key, value] of Object.entries(argRecord)) {
    const placeholder = `{${key}}`;
    if (resolvedPath.includes(placeholder)) {
      resolvedPath = resolvedPath.replaceAll(placeholder, encodeURIComponent(String(value)));
      delete argRecord[key];
    }
  }
  url.pathname = resolvedPath;

  const method = httpMethod.toUpperCase();
  const headers: Record<string, string> = {};

  // Inject the resolved upstream header server-side only. A null credential means
  // an anonymous call: no auth header (and no empty Authorization) is sent.
  if (credential) {
    headers[credential.headerName] = credential.headerValue;
  }

  // Never follow redirects: the host check must apply to every hop.
  const init: RequestInit = { method, headers, redirect: 'error' };

  if (method !== 'GET' && method !== 'HEAD') {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(argRecord);
  } else {
    for (const [key, value] of Object.entries(argRecord)) {
      url.searchParams.set(key, String(value));
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
  try {
    const response = await fetch(url.toString(), { ...init, signal: controller.signal });
    const text = await response.text();
    if (text.length > MAX_RESPONSE_BYTES) {
      return blocked('Upstream response exceeds the 1 MB size limit.');
    }
    return {
      content: [{ type: 'text', text }],
      isError: !response.ok,
      ...(response.ok ? {} : { rpcErrorCode: -32003 }),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'OpenAPI fetch failed';
    return blocked(message);
  } finally {
    clearTimeout(timer);
  }
}
