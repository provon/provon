import type {
  GatewayProvider,
  GatewayProviderCapabilities,
  GatewayProviderDriver,
} from '../types.js';
import { createOpenAICompatibleProviderManifest } from '../preset-provider-manifests.js';
import { openAICompatibleTranslator } from './translator.js';

export function openAICompatibleDriver(input: {
  provider: GatewayProvider;
  displayName: string;
  defaultBaseUrl: string;
  priority: number;
  modelPatterns: RegExp[];
  capabilities?: GatewayProviderCapabilities;
  headers?: Record<string, string>;
  customBaseUrl?: boolean;
  requiresBaseUrl?: boolean;
  adapter?: GatewayProviderDriver['adapter'];
}): GatewayProviderDriver {
  const manifest = createOpenAICompatibleProviderManifest(input);
  return {
    id: manifest.provider,
    manifest,
    adapter: input.adapter ?? openAICompatibleTranslator,
  };
}
