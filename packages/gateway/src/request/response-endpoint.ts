import type { GatewayResponseEndpoint } from './protected-response.js';
export function responseEndpointFromPath(path: string): GatewayResponseEndpoint | null {
  if (path.endsWith('/chat/completions')) return 'chat-completions';
  if (path.endsWith('/responses')) return 'responses';
  if (path.endsWith('/messages')) return 'messages';
  return null;
}
