import { actorApiKeyId } from '@provon/auth/request-context';
import type { GatewayPipelineContext, GatewayPlugin } from '@provon/gateway/request/pipeline';
import type { GatewayPluginConfig } from '@provon/gateway/settings/schema';
import type { GatewayServiceRequestInput } from '../proxy/service-dependencies.js';
import type { BuiltinGatewayPluginId } from './builtin-plugin-ids.js';
import { isGatewayEventStreamResponse, isTextualGatewayResponse } from './http-body.js';
import { requireGatewayRequestContext, stateValue } from './state.js';

const EXACT_RESPONSE_CACHE_STATE = 'gateway.exact_response_cache';
const EXACT_RESPONSE_CACHE_HIT_STATE = 'gateway.exact_response_cache_hit';
const DEFAULT_EXACT_RESPONSE_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_EXACT_RESPONSE_CACHE_MAX_BODY_BYTES = 512 * 1024;
const DEFAULT_EXACT_RESPONSE_CACHE_MAX_ENTRIES = 1024;
const MAX_EXACT_RESPONSE_CACHE_BYTES = 16 * 1024 * 1024;

interface ExactResponseCacheEntry {
  status: number;
  statusText: string;
  headers: [string, string][];
  bodyText: string;
  expiresAt: number;
  sizeBytes: number;
}

interface ExactResponseCacheState {
  key: string;
  ttlMs: number;
  maxBodyBytes: number;
  maxEntries: number;
}

const exactResponseCacheEntries = new Map<string, ExactResponseCacheEntry>();
let exactResponseCacheBytes = 0;

export function createGatewayExactResponseCachePlugin(
  input: GatewayServiceRequestInput,
  id: BuiltinGatewayPluginId,
  config: GatewayPluginConfig | undefined,
): GatewayPlugin {
  return {
    id,
    category: 'execution',
    version: 1,
    priority: 650,
    phases: {
      upstream_select: async (ctx) => {
        if (ctx.response || ctx.attempts.length === 0) return;
        const state = await exactResponseCacheState(ctx, config);
        if (!state) return;
        ctx.state.set(EXACT_RESPONSE_CACHE_STATE, state);
        const hit = readExactResponseCache(state.key, input.now());
        if (!hit) return;
        ctx.state.set(EXACT_RESPONSE_CACHE_HIT_STATE, true);
        return {
          kind: 'respond',
          halt: false,
          response: responseFromExactCache(hit, ctx.requestId),
        };
      },
      response_transform: (ctx) => {
        if (ctx.state.get(EXACT_RESPONSE_CACHE_HIT_STATE)) return;
        const state = stateValue<ExactResponseCacheState>(ctx, EXACT_RESPONSE_CACHE_STATE);
        if (!state || !ctx.response || !isExactCacheableResponse(ctx.response)) return;
        const response = ctx.response;
        const reader = response.body!.getReader();
        const chunks: Uint8Array[] = [];
        let sizeBytes = 0;
        let cacheable = true;
        // Observe only the bytes consumed by the client. No clone/tee, no eager
        // drain, and an oversized or cancelled response is never cached.
        const body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const chunk = await reader.read();
              if (chunk.done) {
                if (cacheable) {
                  const bytes = new Uint8Array(sizeBytes);
                  let offset = 0;
                  for (const part of chunks) {
                    bytes.set(part, offset);
                    offset += part.byteLength;
                  }
                  writeExactResponseCache(
                    state.key,
                    {
                      status: response.status,
                      statusText: response.statusText,
                      headers: exactCacheHeaders(response.headers),
                      bodyText: new TextDecoder().decode(bytes),
                      expiresAt: input.now() + state.ttlMs,
                      sizeBytes,
                    },
                    state.maxEntries,
                    input.now(),
                  );
                }
                chunks.length = 0;
                reader.releaseLock();
                controller.close();
                return;
              }
              sizeBytes += chunk.value.byteLength;
              if (
                cacheable &&
                sizeBytes <= Math.min(state.maxBodyBytes, MAX_EXACT_RESPONSE_CACHE_BYTES)
              ) {
                chunks.push(chunk.value.slice());
              } else {
                cacheable = false;
                chunks.length = 0;
              }
              controller.enqueue(chunk.value);
            } catch (error) {
              chunks.length = 0;
              reader.releaseLock();
              controller.error(error);
            }
          },
          async cancel(reason) {
            cacheable = false;
            chunks.length = 0;
            try {
              await reader.cancel(reason);
            } finally {
              reader.releaseLock();
            }
          },
        });
        const headers = new Headers(response.headers);
        headers.delete('content-length');
        ctx.response = new Response(body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      },
    },
  };
}

async function exactResponseCacheState(
  ctx: GatewayPipelineContext,
  config: GatewayPluginConfig | undefined,
): Promise<ExactResponseCacheState | null> {
  if (!config?.enabled) return null;
  const parsed = ctx.parsedRequest;
  if (
    !parsed ||
    parsed.metadata.stream ||
    ctx.request.method !== 'POST' ||
    ctx.attempts.length === 0
  ) {
    return null;
  }
  const contentType = ctx.request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('json')) return null;
  const ttlMs = positiveIntegerConfig(config.config, 'ttlMs', DEFAULT_EXACT_RESPONSE_CACHE_TTL_MS);
  if (ttlMs <= 0) return null;
  const maxBodyBytes = positiveIntegerConfig(
    config.config,
    'maxBodyBytes',
    DEFAULT_EXACT_RESPONSE_CACHE_MAX_BODY_BYTES,
  );
  const maxEntries = positiveIntegerConfig(
    config.config,
    'maxEntries',
    DEFAULT_EXACT_RESPONSE_CACHE_MAX_ENTRIES,
  );
  return { key: await exactResponseCacheKey(ctx), ttlMs, maxBodyBytes, maxEntries };
}

async function exactResponseCacheKey(ctx: GatewayPipelineContext): Promise<string> {
  const requestContext = requireGatewayRequestContext(ctx);
  const attempt = ctx.attempts[0]!;
  const bodyHash = await hashForCache(ctx.requestBodyText);
  const baseUrlHash = await hashForCache(attempt.upstream.baseUrl ?? '');
  const parts = [
    'v1',
    requestContext.organizationId,
    requestContext.projectId,
    actorApiKeyId(requestContext.actor) ?? 'no-key',
    ctx.request.method,
    ctx.path,
    ctx.runtimeSnapshot?.updatedAt?.toString() ?? 'runtime:none',
    attempt.provider,
    attempt.authType,
    attempt.gatewayModel ?? '',
    attempt.upstreamModel ?? '',
    attempt.upstream.targetId ?? '',
    attempt.upstream.target?.id ?? '',
    attempt.upstream.credential?.id ?? '',
    baseUrlHash,
    bodyHash,
  ];
  return `gateway:exact-response:${parts.map(encodeURIComponent).join(':')}`;
}

function readExactResponseCache(key: string, nowMs: number): ExactResponseCacheEntry | null {
  const entry = exactResponseCacheEntries.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= nowMs) {
    deleteExactResponseCacheEntry(key);
    return null;
  }
  return entry;
}

function writeExactResponseCache(
  key: string,
  entry: ExactResponseCacheEntry,
  maxEntries: number,
  nowMs: number,
): void {
  if (maxEntries === 0 || entry.sizeBytes > MAX_EXACT_RESPONSE_CACHE_BYTES) return;
  for (const [cachedKey, cached] of exactResponseCacheEntries) {
    if (cached.expiresAt <= nowMs) deleteExactResponseCacheEntry(cachedKey);
  }
  deleteExactResponseCacheEntry(key);
  exactResponseCacheEntries.set(key, entry);
  exactResponseCacheBytes += entry.sizeBytes;
  while (
    exactResponseCacheEntries.size > maxEntries ||
    exactResponseCacheBytes > MAX_EXACT_RESPONSE_CACHE_BYTES
  ) {
    const oldest = exactResponseCacheEntries.keys().next().value;
    if (oldest === undefined) return;
    deleteExactResponseCacheEntry(oldest);
  }
}

function deleteExactResponseCacheEntry(key: string): void {
  const entry = exactResponseCacheEntries.get(key);
  if (!entry) return;
  exactResponseCacheBytes -= entry.sizeBytes;
  exactResponseCacheEntries.delete(key);
}

function responseFromExactCache(entry: ExactResponseCacheEntry, requestId: string): Response {
  const headers = new Headers(entry.headers);
  headers.set('x-provon-cache', 'hit');
  headers.set('x-provon-request-id', requestId);
  headers.delete('content-length');
  return new Response(entry.bodyText, {
    status: entry.status,
    statusText: entry.statusText,
    headers,
  });
}

function isExactCacheableResponse(response: Response): boolean {
  return (
    response.status === 200 &&
    Boolean(response.body) &&
    !isGatewayEventStreamResponse(response.headers) &&
    isTextualGatewayResponse(response.headers)
  );
}

function exactCacheHeaders(headers: Headers): [string, string][] {
  const blocked = new Set([
    'connection',
    'content-length',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
    'x-provon-request-id',
    'x-provon-cache',
  ]);
  return [...headers.entries()].filter(([key]) => !blocked.has(key.toLowerCase()));
}

function positiveIntegerConfig(
  config: Record<string, unknown> | undefined,
  key: string,
  fallback: number,
): number {
  const value = config?.[key];
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : fallback;
}

async function hashForCache(text: string): Promise<string> {
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(
      '',
    );
  }
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}
