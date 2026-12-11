import type {
  GatewayProvider,
  GatewayProviderCatalogMetadata,
  GatewayProviderModelCatalogEntry,
} from '../providers/types.js';
import { MODEL_CATALOG } from '@provon/model-pricing/catalog';
import type { ModelCatalogEntry } from '@provon/model-pricing/types';
import { filterGatewayModelDefinitionsForProvider, gatewayProviderModelId } from './filters.js';
import type { GatewayProviderModelDefinition } from './types.js';

const GATEWAY_MODEL_CATALOG_DEFINITIONS: readonly GatewayProviderModelDefinition[] =
  MODEL_CATALOG.map((entry: ModelCatalogEntry) => ({
    ...entry,
    source: 'catalog' as const,
  })) as readonly GatewayProviderModelDefinition[];

export const GATEWAY_CHAT_PROVIDER_MODEL_CATALOG: Partial<
  Record<GatewayProvider, GatewayProviderCatalogMetadata>
> = {
  openai: providerCatalog('openai', 'openai/gpt-5-mini'),
  anthropic: {
    ...providerCatalog('anthropic', 'anthropic/claude-haiku-4.5'),
    note: 'Anthropic requests are translated from OpenAI chat completions to Messages API.',
  },
  azure: {
    ...emptyCatalog('gpt-4o-mini'),
    baseUrlPlaceholder: 'https://{resource}.openai.azure.com',
    note: 'Uses Azure deployment-style routes. Model availability is deployment-scoped.',
  },
  openrouter: providerCatalog('openrouter', 'openai/gpt-5-mini'),
  gemini: {
    ...providerCatalog('gemini', 'google/gemini-2.5-flash'),
    note: 'Gemini native protocol. The gateway translates OpenAI chat completions into generateContent.',
  },
  'gemini-enterprise': {
    ...providerCatalog('gemini-enterprise', 'google/gemini-2.5-flash'),
    baseUrlPlaceholder:
      'https://{region}-aiplatform.googleapis.com/v1/projects/{project}/locations/{region}/publishers/google',
    note: 'Formerly Vertex AI. Uses Gemini native protocol with Google Cloud bearer-token authentication.',
  },
  cloudflare: {
    ...emptyCatalog('@cf/meta/llama-3.1-8b-instruct'),
    baseUrlPlaceholder: 'https://api.cloudflare.com/client/v4/accounts/<account_id>/ai/run',
    note: 'Workers AI native protocol. Model discovery requires a Cloudflare-specific catalog source.',
  },
  cohere: {
    ...providerCatalog('cohere', 'cohere/command-a'),
    note: 'Cohere chat requests are translated from OpenAI chat completions to Cohere Chat API.',
  },
  groq: emptyCatalog('llama-3.3-70b-versatile'),
  mistral: providerCatalog('mistral', 'mistral/mistral-small'),
  deepseek: {
    exampleModel: 'deepseek/deepseek-flash',
    models: [
      {
        id: 'deepseek/deepseek-flash',
        label: 'DeepSeek Flash',
        category: 'text',
        tags: ['file-input', 'prompt-caching', 'reasoning', 'structured-output', 'tools', 'vision'],
      },
      {
        id: 'deepseek/deepseek-v4-pro',
        label: 'DeepSeek V4 Pro',
        category: 'text',
        tags: ['prompt-caching', 'reasoning', 'structured-output', 'tools'],
      },
    ],
    note: 'Model ids match the DeepSeek API; other catalog ids are historical price entries only.',
  },
  together: emptyCatalog('meta-llama/Llama-3.3-70B-Instruct-Turbo'),
  fireworks: emptyCatalog('accounts/fireworks/models/llama-v3p3-70b-instruct'),
  nvidia: {
    ...providerCatalog('nvidia', 'nvidia/nemotron-3.5-lightning'),
    baseUrlPlaceholder: 'https://integrate.api.nvidia.com/v1',
    note: 'NVIDIA NIM uses an OpenAI-compatible API shape. Self-hosted NIM endpoints can be configured as a custom public base URL.',
  },
  cerebras: providerCatalog('cerebras', 'cerebras/llama-3.3-70b'),
  sambanova: emptyCatalog('Meta-Llama-3.1-405B-Instruct'),
  mimo: providerCatalog('mimo', 'xiaomi/mimo-v2.6-pro'),
  kimi: providerCatalog('kimi', 'moonshotai/kimi-k2.6'),
  doubao: providerCatalog('doubao', 'bytedance/seed-2.1-turbo'),
  minimax: providerCatalog('minimax', 'minimax/minimax-m3'),
  qwen: providerCatalog('qwen', 'alibaba/qwen3.6-plus'),
  zai: {
    ...providerCatalog('zai', 'zai/glm-5.1'),
    note: 'Z.ai / Zhipu GLM-compatible endpoint.',
  },
  xai: providerCatalog('xai', 'xai/grok-4.3'),
  perplexity: providerCatalog('perplexity', 'perplexity/sonar'),
  stepfun: {
    ...providerCatalog('stepfun', 'stepfun/step-3.7-flash'),
    note: 'The gateway also accepts step/ as an alias.',
  },
  'openai-compatible': {
    ...emptyCatalog('your-model'),
    baseUrlPlaceholder: 'https://api.example.com/v1',
    note: 'Use for user-owned OpenAI-compatible endpoints. Provon blocks private and internal hosts.',
  },
};

function catalogModelsFromDefinitions(
  definitions: readonly GatewayProviderModelDefinition[],
): readonly GatewayProviderModelCatalogEntry[] {
  return definitions
    .filter((definition) => definition.catalogVisible !== false)
    .map(({ catalogVisible: _catalogVisible, source: _source, ...model }) => model);
}

function providerCatalog(provider: string, exampleModel: string): GatewayProviderCatalogMetadata {
  return {
    exampleModel: gatewayProviderModelId(provider, exampleModel),
    models: catalogModelsFromDefinitions(
      filterGatewayModelDefinitionsForProvider(provider, GATEWAY_MODEL_CATALOG_DEFINITIONS),
    ).map((model) => ({
      ...model,
      id: gatewayProviderModelId(provider, model.id),
    })),
  };
}

function emptyCatalog(exampleModel: string): GatewayProviderCatalogMetadata {
  return {
    exampleModel,
    models: [],
  };
}
