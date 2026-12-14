import type { GatewayProviderEndpoint } from '@provon/gateway/providers/types';

export const PROVIDER_ENDPOINT_OPTIONS: ReadonlyArray<{
  value: GatewayProviderEndpoint;
  label: string;
}> = [
  { value: 'chat-completions', label: 'Chat completions' },
  { value: 'responses', label: 'Responses' },
  { value: 'decisions', label: 'Decisions' },
  { value: 'messages', label: 'Messages' },
  { value: 'embeddings', label: 'Embeddings' },
  { value: 'rerank', label: 'Rerank' },
  { value: 'ocr', label: 'OCR' },
  { value: 'image-generations', label: 'Image generation' },
  { value: 'image-edits', label: 'Image edits' },
  { value: 'image-variations', label: 'Image variations' },
  { value: 'audio-transcriptions', label: 'Audio transcription' },
  { value: 'audio-speech', label: 'Audio speech (TTS)' },
  { value: 'moderations', label: 'Moderations' },
  { value: 'videos', label: 'Videos' },
  { value: 'video-extensions', label: 'Video extensions' },
  { value: 'video-edits', label: 'Video edits' },
];

const ENDPOINT_LABELS: Partial<Record<GatewayProviderEndpoint, string>> = {
  'chat-completions': 'Chat',
  responses: 'Responses',
  decisions: 'Decisions',
  embeddings: 'Embeddings',
  rerank: 'Rerank',
  ocr: 'OCR',
  'audio-speech': 'TTS',
  'audio-transcriptions': 'ASR',
  'image-generations': 'Images',
  'image-edits': 'Image edits',
  'image-variations': 'Variations',
  videos: 'Videos',
  'video-extensions': 'Video extend',
  'video-edits': 'Video edits',
};

export function providerEndpointLabel(endpoint: GatewayProviderEndpoint): string {
  return ENDPOINT_LABELS[endpoint] ?? endpoint;
}
