import { DEFAULT_API_URL } from '../auth-store.js';

/** Hosted Gateway origin, mirroring packages/app public-service-base-url. */
export const HOSTED_GATEWAY_BASE_URL = 'https://gateway.provon.dev/v1';
/** Self-hosted runtimes mount the Gateway under `/gateway/v1` on the API origin. */
export const SELF_HOSTED_GATEWAY_PATH = '/gateway/v1';

/** Environment variable every env-keyed agent reads the Provon project key from. */
export const PROVON_API_KEY_ENV = 'PROVON_API_KEY';

/** Provider id used inside each agent's own provider configuration. */
export const PROVIDER_ID = 'provon';

/** Documented starter model; any provider-qualified Gateway model id can replace it. */
export const DEFAULT_GATEWAY_MODEL = 'openai/gpt-4o-mini';

/** Stands in for a real key during --dry-run so previews mint nothing. */
export const SETUP_KEY_PLACEHOLDER = 'sk_provon_placeholder';

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

/**
 * Resolve the OpenAI-compatible Gateway base URL.
 *
 * Precedence: explicit flag → `PROVON_GATEWAY_URL` → hosted default for the
 * hosted API origin → `<api-origin>/gateway/v1` for self-hosted runtimes.
 */
export function resolveGatewayBaseUrl(input: {
  apiUrl: string;
  env: Record<string, string | undefined>;
  override?: string;
}): string {
  const explicit = input.override?.trim() || input.env['PROVON_GATEWAY_URL']?.trim();
  if (explicit) return stripTrailingSlash(explicit);
  const apiUrl = stripTrailingSlash(input.apiUrl);
  if (apiUrl === DEFAULT_API_URL) return HOSTED_GATEWAY_BASE_URL;
  return `${new URL(apiUrl).origin}${SELF_HOSTED_GATEWAY_PATH}`;
}

/**
 * Claude Code's Anthropic SDK appends `/v1/messages` to the base URL itself,
 * so the Anthropic-style base is the Gateway base without its trailing `/v1`.
 */
export function anthropicBaseUrlFor(gatewayBaseUrl: string): string {
  return stripTrailingSlash(gatewayBaseUrl).replace(/\/v1$/, '');
}

/**
 * Antigravity CLI gateway mode appends `/v1/models` and `/v1/chat/completions`
 * to the configured URL itself, so it takes the Gateway root without `/v1`.
 */
export function gatewayRootUrlFor(gatewayBaseUrl: string): string {
  return stripTrailingSlash(gatewayBaseUrl).replace(/\/v1$/, '');
}

/** Antigravity CLI (agy) enterprise gateway environment variables. */
export const AGY_GATEWAY_URL_ENV = 'AGY_LLM_GATEWAY_URL';
export const AGY_GATEWAY_API_KEY_ENV = 'AGY_LLM_GATEWAY_API_KEY';
export const AGY_GATEWAY_WIRE_ENV = 'AGY_LLM_GATEWAY_WIRE_PROTOCOL';
export const AGY_GATEWAY_MODELS_ENV = 'AGY_LLM_GATEWAY_MODELS';
