/**
 * The preset driver table: every provider's metadata paired with the
 * translator that speaks its upstream API. Importing this module loads all
 * translators, so it stays behind the runtime registry.
 */
import type {
  GatewayProviderTranslator,
  GatewayProviderDriver,
  GatewayProviderManifest,
} from './types.js';
import { anthropicTranslator } from './anthropic/translator.js';
import { azureTranslator } from './azure/translator.js';
import { cloudflareTranslator } from './cloudflare/translator.js';
import { cohereTranslator } from './cohere/translator.js';
import { geminiTranslator } from './gemini/translator.js';
import {
  ANTHROPIC_PROVIDER_MANIFEST,
  AZURE_PROVIDER_MANIFEST,
  PRESET_GATEWAY_PROVIDER_MANIFESTS,
  CLOUDFLARE_PROVIDER_MANIFEST,
  COHERE_PROVIDER_MANIFEST,
  FASTINO_PROVIDER_MANIFEST,
  GEMINI_ENTERPRISE_PROVIDER_MANIFEST,
  GEMINI_PROVIDER_MANIFEST,
  TYPESAFE_PROVIDER_MANIFEST,
  SUBQ_PROVIDER_MANIFEST,
  SYSTEMONE_PROVIDER_MANIFEST,
  LIQUID_PROVIDER_MANIFEST,
} from './preset-provider-manifests.js';
import { openAICompatibleTranslator } from './openai-compatible/translator.js';
import { systemOneTranslator } from './systemone/translator.js';

const API_TRANSLATORS = new Map<GatewayProviderManifest, GatewayProviderTranslator>([
  [ANTHROPIC_PROVIDER_MANIFEST, anthropicTranslator],
  [AZURE_PROVIDER_MANIFEST, azureTranslator],
  [CLOUDFLARE_PROVIDER_MANIFEST, cloudflareTranslator],
  [COHERE_PROVIDER_MANIFEST, cohereTranslator],
  [GEMINI_PROVIDER_MANIFEST, geminiTranslator],
  [GEMINI_ENTERPRISE_PROVIDER_MANIFEST, geminiTranslator],
  [LIQUID_PROVIDER_MANIFEST, systemOneTranslator],
  [FASTINO_PROVIDER_MANIFEST, systemOneTranslator],
  [TYPESAFE_PROVIDER_MANIFEST, systemOneTranslator],
  [SUBQ_PROVIDER_MANIFEST, systemOneTranslator],
  [SYSTEMONE_PROVIDER_MANIFEST, systemOneTranslator],
]);

export const presetGatewayProviderDrivers: readonly GatewayProviderDriver[] = [
  ...PRESET_GATEWAY_PROVIDER_MANIFESTS.map((manifest) => ({
    id: manifest.provider,
    manifest,
    adapter: API_TRANSLATORS.get(manifest) ?? openAICompatibleTranslator,
  })),
];
