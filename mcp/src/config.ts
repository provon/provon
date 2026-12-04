const DEFAULT_API_URL = 'https://api.provon.dev';
const DEFAULT_TIMEOUT_MS = 30_000;

export interface ProvonMcpConfig {
  /** Provon API origin, without a trailing slash or `/v1` suffix. */
  readonly apiUrl: string;
  readonly apiKey: string;
  /** Explicit project id; null means discover the key's single project. */
  readonly projectId: string | null;
  readonly timeoutMs: number;
  /** Expose the optional write tools. Defaults to false (read-only server). */
  readonly writesEnabled: boolean;
}

export class ProvonMcpConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProvonMcpConfigError';
  }
}

export function readProvonMcpConfig(
  env: Record<string, string | undefined> = process.env,
): ProvonMcpConfig {
  return {
    apiUrl: normalizeApiUrl(env['PROVON_API_URL']),
    apiKey: requiredValue(env['PROVON_API_KEY'], 'PROVON_API_KEY'),
    projectId: optionalValue(env['PROVON_PROJECT_ID']),
    timeoutMs: optionalPositiveInteger(env['PROVON_MCP_TIMEOUT_MS']) ?? DEFAULT_TIMEOUT_MS,
    writesEnabled: optionalBoolean(env['PROVON_MCP_ENABLE_WRITES']),
  };
}

function normalizeApiUrl(raw: string | undefined): string {
  const candidate = (raw ?? DEFAULT_API_URL).trim();
  if (!candidate) return DEFAULT_API_URL;

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new ProvonMcpConfigError('PROVON_API_URL must be an absolute http(s) URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ProvonMcpConfigError('PROVON_API_URL must be an absolute http(s) URL.');
  }

  url.search = '';
  url.hash = '';
  url.pathname = url.pathname.replace(/\/+$/, '');
  if (url.pathname.endsWith('/v1')) url.pathname = url.pathname.slice(0, -3);
  if (url.pathname === '') url.pathname = '/';
  return url.toString().replace(/\/+$/, '');
}

function requiredValue(value: string | undefined, name: string): string {
  const trimmed = value?.trim();
  if (!trimmed) throw new ProvonMcpConfigError(`Missing ${name}.`);
  return trimmed;
}

function optionalValue(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function optionalPositiveInteger(value: string | undefined): number | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new ProvonMcpConfigError('PROVON_MCP_TIMEOUT_MS must be a positive integer.');
  }
  return parsed;
}

function optionalBoolean(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}
