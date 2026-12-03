import type {
  GatewayProviderCapabilities,
  GatewayProviderEndpoint,
  GatewayProviderEndpointCapability,
  GatewayProviderFeature,
  GatewayApiShape,
} from './types.js';

export const CHAT_COMPLETIONS_ENDPOINT = endpoint('chat-completions', [
  '/chat/completions',
  '/v1/chat/completions',
]);
export const RESPONSES_ENDPOINT = endpoint('responses', ['/responses', '/v1/responses']);
export const MESSAGES_ENDPOINT = endpoint('messages', ['/messages', '/v1/messages']);
export const EMBEDDINGS_ENDPOINT = endpoint('embeddings', ['/embeddings', '/v1/embeddings']);
export const RERANK_ENDPOINT = endpoint('rerank', ['/rerank', '/v1/rerank', '/reranking']);
export const IMAGE_GENERATIONS_ENDPOINT = endpoint('image-generations', [
  '/images/generations',
  '/v1/images/generations',
]);
export const IMAGE_EDITS_ENDPOINT = endpoint('image-edits', ['/images/edits', '/v1/images/edits']);
export const IMAGE_VARIATIONS_ENDPOINT = endpoint('image-variations', [
  '/images/variations',
  '/v1/images/variations',
]);
export const AUDIO_TRANSCRIPTIONS_ENDPOINT = endpoint('audio-transcriptions', [
  '/audio/transcriptions',
  '/v1/audio/transcriptions',
]);
export const AUDIO_SPEECH_ENDPOINT = endpoint('audio-speech', [
  '/audio/speech',
  '/v1/audio/speech',
]);
export const MODERATIONS_ENDPOINT = endpoint('moderations', ['/moderations', '/v1/moderations']);
export const BATCHES_ENDPOINT = endpoint('batches', ['/batches', '/v1/batches']);
export const FILES_ENDPOINT = endpoint('files', ['/files', '/v1/files']);
export const FINE_TUNING_ENDPOINT = endpoint('fine-tuning', ['/fine_tuning', '/v1/fine_tuning']);
export const VECTOR_STORES_ENDPOINT = endpoint('vector-stores', [
  '/vector_stores',
  '/v1/vector_stores',
]);
export const REALTIME_ENDPOINT = endpoint('realtime', [
  '/realtime',
  '/v1/realtime',
  '/realtime/client_secrets',
  '/v1/realtime/client_secrets',
  '/realtime/calls',
  '/v1/realtime/calls',
  '/realtime/transcription_sessions',
  '/v1/realtime/transcription_sessions',
]);
export const VIDEO_EXTENSIONS_ENDPOINT = endpoint('video-extensions', [
  '/videos/extensions',
  '/v1/videos/extensions',
]);
export const VIDEO_EDITS_ENDPOINT = endpoint('video-edits', ['/videos/edits', '/v1/videos/edits']);
export const VIDEOS_ENDPOINT = endpoint('videos', [
  '/videos',
  '/v1/videos',
  '/videos/*',
  '/v1/videos/*',
]);
export const CLASSIFY_ENDPOINT = endpoint('classify', ['/classify', '/classification']);
export const PIPELINE_ENDPOINT = endpoint('pipeline', ['/pipeline', '/inference']);
export const DECISIONS_ENDPOINT = endpoint(
  'decisions',
  ['/decisions', '/v1/decisions', '/systemone', '/v1/systemone'],
  {
    nativeEndpoint: '/v1/systemone',
    requestShape: 'provider-native',
    responseShape: 'provider-native',
  },
);

export const GATEWAY_ENDPOINT_CAPABILITIES = [
  CHAT_COMPLETIONS_ENDPOINT,
  RESPONSES_ENDPOINT,
  MESSAGES_ENDPOINT,
  EMBEDDINGS_ENDPOINT,
  RERANK_ENDPOINT,
  IMAGE_GENERATIONS_ENDPOINT,
  IMAGE_EDITS_ENDPOINT,
  IMAGE_VARIATIONS_ENDPOINT,
  AUDIO_TRANSCRIPTIONS_ENDPOINT,
  AUDIO_SPEECH_ENDPOINT,
  MODERATIONS_ENDPOINT,
  BATCHES_ENDPOINT,
  FILES_ENDPOINT,
  FINE_TUNING_ENDPOINT,
  VECTOR_STORES_ENDPOINT,
  REALTIME_ENDPOINT,
  VIDEO_EXTENSIONS_ENDPOINT,
  VIDEO_EDITS_ENDPOINT,
  VIDEOS_ENDPOINT,
  CLASSIFY_ENDPOINT,
  PIPELINE_ENDPOINT,
  DECISIONS_ENDPOINT,
] as const satisfies readonly GatewayProviderEndpointCapability[];

export function isChatCompletions(path: string): boolean {
  return gatewayEndpointForPath(path) === 'chat-completions';
}

export function isResponses(path: string): boolean {
  return gatewayEndpointForPath(path) === 'responses';
}

export function isEmbeddings(path: string): boolean {
  return gatewayEndpointForPath(path) === 'embeddings';
}

export function isRerank(path: string): boolean {
  return gatewayEndpointForPath(path) === 'rerank';
}

export function isDecisions(path: string): boolean {
  return gatewayEndpointForPath(path) === 'decisions';
}

export function normalizedPath(path: string): string {
  const pathname = path.split('?', 1)[0]?.trim().toLowerCase() ?? '';
  return pathname.startsWith('/') ? pathname : `/${pathname}`;
}

export function gatewayEndpointForPath(path: string): GatewayProviderEndpoint | null {
  const normalized = normalizedPath(path);
  return (
    GATEWAY_ENDPOINT_CAPABILITIES.find((capability) =>
      capability.paths.some((candidate) => endpointPathMatches(normalized, candidate)),
    )?.endpoint ?? null
  );
}

export function gatewayOperationNameForPath(path: string): string {
  return gatewayOperationNameForEndpoint(gatewayEndpointForPath(path));
}

function gatewayOperationNameForEndpoint(endpoint: GatewayProviderEndpoint | null): string {
  switch (endpoint) {
    case 'embeddings':
      return 'embeddings';
    case 'rerank':
      return 'rerank';
    case 'moderations':
      return 'moderation';
    case 'image-generations':
    case 'image-edits':
    case 'image-variations':
      return 'image';
    case 'audio-speech':
      return 'text_to_speech';
    case 'audio-transcriptions':
      return 'speech_to_text';
    case 'messages':
    case 'chat-completions':
    case 'responses':
      return 'chat';
    case 'realtime':
      return 'realtime';
    case 'video-extensions':
    case 'video-edits':
    case 'videos':
      return 'video';
    case 'decisions':
      return 'decision';
    default:
      return 'inference';
  }
}

export function capabilities(
  endpoints: readonly GatewayProviderEndpointCapability[],
  features: readonly GatewayProviderFeature[],
): GatewayProviderCapabilities {
  return { endpoints, features };
}

export function translated(
  capability: GatewayProviderEndpointCapability,
  options: EndpointCapabilityOptions = {},
): GatewayProviderEndpointCapability {
  return { ...capability, ...options, translated: true };
}

export function withEndpointFeatures(
  capability: GatewayProviderEndpointCapability,
  features: readonly GatewayProviderFeature[],
): GatewayProviderEndpointCapability {
  return { ...capability, features };
}

export interface EndpointCapabilityOptions {
  features?: readonly GatewayProviderFeature[];
  bridgesTo?: GatewayProviderEndpoint;
  nativeEndpoint?: string;
  requestShape?: GatewayApiShape;
  responseShape?: GatewayApiShape;
}

function endpoint(
  endpoint: GatewayProviderEndpoint,
  paths: readonly string[],
  options: EndpointCapabilityOptions = {},
): GatewayProviderEndpointCapability {
  return { endpoint, paths, ...options, translated: false };
}

function endpointPathMatches(normalized: string, candidate: string): boolean {
  const normalizedCandidate = normalizedPath(candidate);
  if (normalizedCandidate.endsWith('/*')) {
    const base = normalizedCandidate.slice(0, -2);
    return normalized.startsWith(`${base}/`);
  }
  return normalized === normalizedCandidate || normalized.endsWith(normalizedCandidate);
}
