import type { McpCallToolOutput } from '../connection-pool.js';
import type { HostedToolDescriptor, HostedToolExecutor } from './registry.js';

export interface WebSearchOptions {
  fetch?: typeof fetch;
  resolveHostname?: (hostname: string) => Promise<readonly string[]>;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

interface SearchPageResponse {
  ok: boolean;
  status: number;
  body: Uint8Array;
}

export const WEB_SEARCH_TOOL: HostedToolDescriptor = {
  name: 'web_search',
  title: 'Web search',
  description: 'Search the public web and return structured titles, URLs, and snippets.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', minLength: 1, maxLength: 500 },
      max_results: { type: 'integer', minimum: 1, maximum: 10, default: 5 },
    },
    required: ['query'],
    additionalProperties: false,
  },
  defaultAllow: true,
};

export function createWebSearchExecutor(options: WebSearchOptions = {}): HostedToolExecutor {
  const fetchImpl = options.fetch ?? fetch;
  return async (args: unknown): Promise<McpCallToolOutput> => {
    const input = asRecord(args);
    const query = typeof input.query === 'string' ? input.query.trim() : '';
    if (!query) return failure('query is required.', -32602);
    const maxResults = boundedInteger(input.max_results, 1, 10, 5);
    const url = new URL('https://html.duckduckgo.com/html/');
    url.searchParams.set('q', query);
    try {
      const response = await fetchSearchPage(url, options, fetchImpl);
      const html = new TextDecoder().decode(response.body);
      if (!response.ok) return failure(`Search provider returned ${response.status}.`, -32000);
      const results = parseDuckDuckGoResults(html).slice(0, maxResults);
      return {
        content: [{ type: 'text', text: JSON.stringify({ query, results }) }],
        structuredContent: { query, results },
        isError: false,
      };
    } catch (error) {
      return failure(errorMessage(error), -32000);
    }
  };
}

async function fetchSearchPage(
  initialUrl: URL,
  options: WebSearchOptions,
  fetchImpl: typeof fetch,
): Promise<SearchPageResponse> {
  let url = initialUrl;
  const maxBytes = options.maxResponseBytes ?? 1_000_000;
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    await assertPublicUrl(url, options.resolveHostname);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 20_000);
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        redirect: 'manual',
        headers: { Accept: 'text/html' },
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) throw new Error('Redirect response omitted Location.');
        url = new URL(location, url);
        continue;
      }
      return {
        ok: response.ok,
        status: response.status,
        body: await readBoundedBody(response, maxBytes),
      };
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('Too many redirects.');
}

async function assertPublicUrl(
  url: URL,
  resolveHostname?: (hostname: string) => Promise<readonly string[]>,
): Promise<void> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new Error('Only HTTP and HTTPS are allowed.');
  if (url.username || url.password) throw new Error('URLs containing credentials are not allowed.');
  if (isBlockedHostname(url.hostname))
    throw new Error('Private or local network targets are blocked.');
  if (resolveHostname) {
    const addresses = await resolveHostname(url.hostname);
    if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
      throw new Error('Private or unresolvable network targets are blocked.');
    }
  }
}

function isBlockedHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized === 'metadata' ||
    normalized.endsWith('.metadata') ||
    normalized === 'metadata.google.internal' ||
    isPrivateAddress(normalized)
  );
}

function isPrivateAddress(address: string): boolean {
  const value = address.toLowerCase();
  if (
    value === '::1' ||
    value === '::' ||
    value.startsWith('fe80:') ||
    value.startsWith('fc') ||
    value.startsWith('fd')
  )
    return true;
  const ipv4 = value.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!ipv4) return false;
  const parts = ipv4.slice(1).map(Number);
  if (parts.some((part) => part > 255)) return true;
  const [first = 0, second = 0] = parts;
  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    first >= 224
  );
}

async function readBoundedBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`Response exceeds the ${maxBytes} byte limit.`);
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function parseDuckDuckGoResults(
  html: string,
): Array<{ title: string; url: string; snippet: string }> {
  const results: Array<{ title: string; url: string; snippet: string }> = [];
  const blocks = html.split(/class="result\s/i).slice(1);
  for (const block of blocks) {
    const link = block.match(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!link) continue;
    const snippet = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div)>/i)?.[1] ?? '';
    const [rawUrl, rawTitle] = [link[1], link[2]];
    if (rawUrl === undefined || rawTitle === undefined) continue;
    const url = decodeDuckDuckGoUrl(decodeHtml(rawUrl));
    if (!url.startsWith('http://') && !url.startsWith('https://')) continue;
    results.push({ title: htmlToText(rawTitle), url, snippet: htmlToText(snippet) });
  }
  return results;
}

function decodeDuckDuckGoUrl(raw: string): string {
  try {
    const url = new URL(raw, 'https://duckduckgo.com');
    return url.searchParams.get('uddg') ?? url.toString();
  } catch {
    return raw;
  }
}

function htmlToText(html: string): string {
  return decodeHtml(
    html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  );
}

function decodeHtml(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCodePoint(Number(code)));
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function boundedInteger(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value)
    ? Math.max(min, Math.min(max, value))
    : fallback;
}

function failure(message: string, rpcErrorCode: number): McpCallToolOutput {
  return { content: [{ type: 'text', text: message }], isError: true, rpcErrorCode };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
