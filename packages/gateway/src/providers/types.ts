import type { GatewayAttempt } from '../attempt/types.js';

/**
 * Provider identity, catalog and protocol-driver vocabulary.
 *
 * These describe what a provider *is* and what its driver can do. Request
 * metadata parsing and attempt execution stay in their own domains.
 */

export type GatewayProvider =
  | 'openai'
  | 'anthropic'
  | 'azure'
  | 'openrouter'
  | 'gemini'
  | 'gemini-enterprise'
  | 'cloudflare'
  | 'cohere'
  | 'groq'
  | 'mistral'
  | 'deepseek'
  | 'together'
  | 'fireworks'
  | 'nvidia'
  | 'cerebras'
  | 'sambanova'
  | 'mimo'
  | 'kimi'
  | 'doubao'
  | 'minimax'
  | 'qwen'
  | 'zai'
  | 'xai'
  | 'perplexity'
  | 'stepfun'
  | 'liquid'
  | 'fastino'
  | 'typesafe'
  | 'subq'
  | 'systemone'
  | 'openai-compatible'
  | 'provon';

export type GatewayUpstreamAuthType = 'byok';

export type GatewayProviderAuthScheme =
  | { kind: 'none'; headers?: Record<string, string> }
  | { kind: 'bearer'; headers?: Record<string, string> }
  | { kind: 'anthropic'; headers?: Record<string, string> }
  | { kind: 'header'; name: string; headers?: Record<string, string> }
  | { kind: 'query'; name: string; headers?: Record<string, string> };

export interface GatewayProviderTranslatorInput {
  attempt: GatewayAttempt;
  bodyText: string;
  bodyBytes?: Uint8Array;
  body?: Record<string, unknown> | null;
  headers?: Headers;
}

export interface GatewayProviderTranslator {
  path(input: GatewayProviderTranslatorInput): string;
  body(input: GatewayProviderTranslatorInput): string;
  bodyInit?(input: GatewayProviderTranslatorInput): BodyInit | undefined;
  mapResponse(response: Response, attempt: GatewayAttempt): Promise<Response>;
  responseShape(attempt: GatewayAttempt): string;
}

export interface GatewayProviderManifest {
  provider: GatewayProvider;
  displayName: string;
  /**
   * Fallback base URL when the upstream supplies none. Optional for providers
   * whose endpoint always comes from configured upstream routing (e.g. the
   * private backend); such providers must set `requiresBaseUrl: true`.
   */
  defaultBaseUrl?: string;
  priority: number;
  authScheme: GatewayProviderAuthScheme;
  openAICompatible: boolean;
  modelPatterns: RegExp[];
  capabilities: GatewayProviderCapabilities;
  /** Alternate provider ids accepted by Gateway routing and UI catalog lookups. */
  aliases?: readonly string[];
  /** Provider catalog metadata exposed through the HTTP API. */
  catalog?: GatewayProviderCatalogMetadata;
  /** This provider represents a user-owned upstream endpoint. */
  customBaseUrl?: boolean;
  /**
   * Operator-managed provider: no user key or endpoint configuration; only its
   * public model names are visible.
   */
  managed?: boolean;
  /** The provider cannot be used until a base URL is explicitly configured. */
  requiresBaseUrl?: boolean;
}

export interface GatewayProviderCatalogMetadata {
  exampleModel: string;
  models: readonly GatewayProviderModelCatalogEntry[];
  baseUrlPlaceholder?: string;
  note?: string;
}

export interface GatewayProviderModelCatalogEntry {
  id: string;
  label: string;
  category?: GatewayProviderModelCategory;
  description?: string;
  tags?: readonly string[];
}

export type GatewayProviderModelCategory =
  | 'text'
  | 'image'
  | 'embeddings'
  | 'audio'
  | 'video'
  | 'rerank'
  | 'moderation'
  | 'classification'
  | 'ocr'
  | 'document'
  | 'asr'
  | 'segmentation'
  | 'detection'
  | 'forecasting'
  | 'tts'
  | 'decision';

export type GatewayProviderEndpoint =
  | 'chat-completions'
  | 'responses'
  | 'messages'
  | 'embeddings'
  | 'rerank'
  | 'ocr'
  | 'image-generations'
  | 'image-edits'
  | 'image-variations'
  | 'audio-transcriptions'
  | 'audio-speech'
  | 'moderations'
  | 'batches'
  | 'files'
  | 'fine-tuning'
  | 'vector-stores'
  | 'realtime'
  | 'video-extensions'
  | 'video-edits'
  | 'videos'
  | 'classify'
  | 'pipeline'
  | 'decisions';

export type GatewayProviderEndpointBridges = Partial<
  Record<GatewayProviderEndpoint, GatewayProviderEndpoint>
>;

export type GatewayProviderEndpointConfig =
  | {
      mode: 'base-url';
      baseUrl: string;
      /** Endpoint families implemented natively by the configured upstream. */
      enabledEndpoints: GatewayProviderEndpoint[];
      /** Public Gateway endpoint families translated through a native upstream endpoint. */
      endpointBridges?: GatewayProviderEndpointBridges;
    }
  | {
      mode: 'exact-url';
      /** Exact URLs for endpoint families implemented natively by the configured upstream. */
      endpointUrls: Partial<Record<GatewayProviderEndpoint, string>>;
      /** Public Gateway endpoint families translated through a native upstream endpoint. */
      endpointBridges?: GatewayProviderEndpointBridges;
    };

export type GatewayProviderFeature =
  | 'streaming'
  | 'tool-calling'
  | 'parallel-tool-calls'
  | 'json-mode'
  | 'structured-outputs'
  | 'reasoning'
  | 'vision-input'
  | 'audio-input'
  | 'audio-output'
  | 'prompt-caching'
  | 'cache-read'
  | 'cache-write'
  | 'reasoning-tokens'
  | 'usage-metadata'
  | 'native-passthrough'
  | 'custom-base-url';

export const GATEWAY_PROVIDER_FEATURES = [
  'streaming',
  'tool-calling',
  'parallel-tool-calls',
  'json-mode',
  'structured-outputs',
  'reasoning',
  'vision-input',
  'audio-input',
  'audio-output',
  'prompt-caching',
  'cache-read',
  'cache-write',
  'reasoning-tokens',
  'usage-metadata',
  'native-passthrough',
  'custom-base-url',
] as const satisfies readonly GatewayProviderFeature[];

export type GatewayApiShape =
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'cohere'
  | 'openai-compatible'
  | 'provider-native';

export interface GatewayProviderEndpointCapability {
  endpoint: GatewayProviderEndpoint;
  /**
   * Gateway paths this provider driver can prepare. Multiple paths may map to
   * the same endpoint family, e.g. `/chat/completions` and `/v1/chat/completions`.
   */
  paths: readonly string[];
  /** Endpoint-scoped features. Falls back to provider-level features when omitted. */
  features?: readonly GatewayProviderFeature[];
  /**
   * Set when this public gateway endpoint is implemented through another
   * provider endpoint family, e.g. `/responses` mapped to chat completions.
   */
  bridgesTo?: GatewayProviderEndpoint;
  /** Native upstream path family used by the adapter, if it differs from paths. */
  nativeEndpoint?: string;
  requestShape?: GatewayApiShape;
  responseShape?: GatewayApiShape;
  /**
   * True when the provider driver translates the OpenAI-style request/response
   * shape into a provider-native protocol instead of simple pass-through.
   */
  translated: boolean;
}

export interface GatewayProviderCapabilities {
  endpoints: readonly GatewayProviderEndpointCapability[];
  features: readonly GatewayProviderFeature[];
}

export interface GatewayProviderDriver {
  id: string;
  manifest: GatewayProviderManifest;
  adapter: GatewayProviderTranslator;
}
