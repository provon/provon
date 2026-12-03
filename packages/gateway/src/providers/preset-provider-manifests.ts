import {
  AUDIO_SPEECH_ENDPOINT,
  AUDIO_TRANSCRIPTIONS_ENDPOINT,
  BATCHES_ENDPOINT,
  CHAT_COMPLETIONS_ENDPOINT,
  DECISIONS_ENDPOINT,
  EMBEDDINGS_ENDPOINT,
  FILES_ENDPOINT,
  FINE_TUNING_ENDPOINT,
  IMAGE_EDITS_ENDPOINT,
  IMAGE_GENERATIONS_ENDPOINT,
  IMAGE_VARIATIONS_ENDPOINT,
  MESSAGES_ENDPOINT,
  MODERATIONS_ENDPOINT,
  REALTIME_ENDPOINT,
  RERANK_ENDPOINT,
  RESPONSES_ENDPOINT,
  VECTOR_STORES_ENDPOINT,
  VIDEO_EDITS_ENDPOINT,
  VIDEO_EXTENSIONS_ENDPOINT,
  VIDEOS_ENDPOINT,
  capabilities,
  translated,
  withEndpointFeatures,
} from './endpoints.js';
import { GATEWAY_CHAT_PROVIDER_MODEL_CATALOG } from '../models/chat-model-catalog.js';
import { GATEWAY_DECISION_PROVIDER_MODEL_CATALOG } from '../models/decision-model-catalog.js';
import { GATEWAY_PROVIDER_ALIASES } from './provider-aliases.js';
import type {
  GatewayProvider,
  GatewayProviderCapabilities,
  GatewayProviderManifest,
} from './types.js';

const OPENAI_MODEL_PATTERNS = [
  /^gpt-/i,
  /^o\d/i,
  /^text-embedding-/i,
  /^chatgpt-/i,
  /^chat-latest$/i,
  /^dall-e/i,
  /^codex-/i,
  /^computer-use-preview$/i,
  /^sora-/i,
  /^tts-/i,
  /^whisper/i,
  /^omni-moderation-/i,
];
const GROQ_MODEL_PATTERNS = [/^llama-/i, /^mixtral-/i, /^gemma/i];
const MISTRAL_MODEL_PATTERNS = [/^mistral/i, /^codestral/i, /^ministral/i];
const DEEPSEEK_MODEL_PATTERNS = [/^deepseek/i];
const NVIDIA_MODEL_PATTERNS = [/^nvidia\//i, /nemotron/i];
const MIMO_MODEL_PATTERNS = [/^mimo-/i];
const KIMI_MODEL_PATTERNS = [/^kimi-/i, /^moonshot-/i];
const DOUBAO_MODEL_PATTERNS = [/^doubao-/i];
const MINIMAX_MODEL_PATTERNS = [/^minimax-/i, /^abab/i];
const QWEN_MODEL_PATTERNS = [/^qwen/i, /^qwq-/i];
const ZAI_MODEL_PATTERNS = [/^glm-/i, /^charglm-/i, /^codegeex-/i];
const XAI_MODEL_PATTERNS = [/^grok-/i];
const PERPLEXITY_MODEL_PATTERNS = [/^sonar/i, /^llama-3\.1-sonar/i];
const STEPFUN_MODEL_PATTERNS = [/^step-/i];
const LIQUID_MODEL_PATTERNS = [/^d1(?:[.-]|$)/i];
const FASTINO_MODEL_PATTERNS = [/^glide$/i];
const TYPESAFE_MODEL_PATTERNS = [/^jev-/i];
const SUBQ_MODEL_PATTERNS = [/^subq-snap-/i];

const OPENAI_COMPATIBLE_CORE_CAPABILITIES = capabilities(
  [CHAT_COMPLETIONS_ENDPOINT, RESPONSES_ENDPOINT, EMBEDDINGS_ENDPOINT],
  ['streaming', 'tool-calling', 'json-mode', 'structured-outputs', 'usage-metadata'],
);

const OPENAI_OFFICIAL_CAPABILITIES = capabilities(
  [
    CHAT_COMPLETIONS_ENDPOINT,
    RESPONSES_ENDPOINT,
    EMBEDDINGS_ENDPOINT,
    IMAGE_GENERATIONS_ENDPOINT,
    IMAGE_EDITS_ENDPOINT,
    IMAGE_VARIATIONS_ENDPOINT,
    VIDEO_EXTENSIONS_ENDPOINT,
    VIDEO_EDITS_ENDPOINT,
    VIDEOS_ENDPOINT,
    AUDIO_TRANSCRIPTIONS_ENDPOINT,
    AUDIO_SPEECH_ENDPOINT,
    MODERATIONS_ENDPOINT,
    BATCHES_ENDPOINT,
    FILES_ENDPOINT,
    FINE_TUNING_ENDPOINT,
    VECTOR_STORES_ENDPOINT,
    REALTIME_ENDPOINT,
  ],
  [
    'streaming',
    'tool-calling',
    'json-mode',
    'structured-outputs',
    'vision-input',
    'audio-input',
    'audio-output',
    'prompt-caching',
    'cache-read',
    'cache-write',
    'reasoning-tokens',
    'reasoning',
    'usage-metadata',
  ],
);

const NVIDIA_NIM_CAPABILITIES = capabilities(
  [CHAT_COMPLETIONS_ENDPOINT, RESPONSES_ENDPOINT, EMBEDDINGS_ENDPOINT],
  [
    'streaming',
    'tool-calling',
    'json-mode',
    'structured-outputs',
    'usage-metadata',
    'custom-base-url',
  ],
);

export const ANTHROPIC_PROVIDER_MANIFEST: GatewayProviderManifest = {
  provider: 'anthropic',
  displayName: 'Anthropic',
  defaultBaseUrl: 'https://api.anthropic.com/v1',
  priority: 20,
  authScheme: { kind: 'anthropic' },
  openAICompatible: false,
  modelPatterns: [/^claude-/i],
  capabilities: capabilities(
    [
      translated(CHAT_COMPLETIONS_ENDPOINT, {
        nativeEndpoint: '/messages',
        requestShape: 'openai',
        responseShape: 'openai',
      }),
      translated(RESPONSES_ENDPOINT, {
        bridgesTo: 'messages',
        nativeEndpoint: '/messages',
        requestShape: 'openai',
        responseShape: 'openai',
      }),
      MESSAGES_ENDPOINT,
    ],
    [
      'streaming',
      'tool-calling',
      'vision-input',
      'prompt-caching',
      'cache-read',
      'cache-write',
      'usage-metadata',
      'native-passthrough',
    ],
  ),
  catalog: GATEWAY_CHAT_PROVIDER_MODEL_CATALOG.anthropic,
};

export const AZURE_PROVIDER_MANIFEST: GatewayProviderManifest = {
  provider: 'azure',
  displayName: 'Azure',
  defaultBaseUrl: 'https://example.openai.azure.com',
  priority: 25,
  authScheme: { kind: 'header', name: 'api-key' },
  openAICompatible: false,
  modelPatterns: [],
  capabilities: capabilities(
    [
      CHAT_COMPLETIONS_ENDPOINT,
      RESPONSES_ENDPOINT,
      EMBEDDINGS_ENDPOINT,
      IMAGE_GENERATIONS_ENDPOINT,
      AUDIO_TRANSCRIPTIONS_ENDPOINT,
      AUDIO_SPEECH_ENDPOINT,
      MODERATIONS_ENDPOINT,
      BATCHES_ENDPOINT,
      FILES_ENDPOINT,
      FINE_TUNING_ENDPOINT,
      VECTOR_STORES_ENDPOINT,
      REALTIME_ENDPOINT,
    ],
    [
      'streaming',
      'tool-calling',
      'json-mode',
      'structured-outputs',
      'vision-input',
      'audio-input',
      'audio-output',
      'usage-metadata',
      'custom-base-url',
    ],
  ),
  aliases: GATEWAY_PROVIDER_ALIASES.azure,
  catalog: GATEWAY_CHAT_PROVIDER_MODEL_CATALOG.azure,
  customBaseUrl: true,
  requiresBaseUrl: true,
};

export const CLOUDFLARE_PROVIDER_MANIFEST: GatewayProviderManifest = {
  provider: 'cloudflare',
  displayName: 'Cloudflare Workers AI',
  defaultBaseUrl: 'https://api.cloudflare.com/client/v4/accounts/account_id/ai/run',
  priority: 145,
  authScheme: { kind: 'bearer' },
  openAICompatible: false,
  modelPatterns: [/^@cf\//i],
  capabilities: capabilities(
    [
      translated(withEndpointFeatures(CHAT_COMPLETIONS_ENDPOINT, ['streaming']), {
        nativeEndpoint: '/client/v4/accounts/{account_id}/ai/run/{model}',
        requestShape: 'openai',
        responseShape: 'openai',
      }),
      translated(withEndpointFeatures(RESPONSES_ENDPOINT, ['streaming']), {
        bridgesTo: 'chat-completions',
        nativeEndpoint: '/client/v4/accounts/{account_id}/ai/run/{model}',
        requestShape: 'openai',
        responseShape: 'openai',
      }),
      translated(EMBEDDINGS_ENDPOINT, {
        nativeEndpoint: '/client/v4/accounts/{account_id}/ai/run/{model}',
        requestShape: 'openai',
        responseShape: 'openai',
      }),
      translated(IMAGE_GENERATIONS_ENDPOINT, {
        nativeEndpoint: '/client/v4/accounts/{account_id}/ai/run/{model}',
        requestShape: 'openai',
        responseShape: 'openai',
      }),
    ],
    [],
  ),
  aliases: GATEWAY_PROVIDER_ALIASES.cloudflare,
  catalog: GATEWAY_CHAT_PROVIDER_MODEL_CATALOG.cloudflare,
  requiresBaseUrl: true,
};

export const COHERE_PROVIDER_MANIFEST: GatewayProviderManifest = {
  provider: 'cohere',
  displayName: 'Cohere',
  defaultBaseUrl: 'https://api.cohere.ai',
  priority: 38,
  authScheme: { kind: 'bearer' },
  openAICompatible: false,
  modelPatterns: [/^command/i, /^embed-/i, /^rerank-/i],
  capabilities: capabilities(
    [
      translated(CHAT_COMPLETIONS_ENDPOINT, {
        nativeEndpoint: '/v1/chat',
        requestShape: 'openai',
        responseShape: 'openai',
      }),
      translated(RESPONSES_ENDPOINT, {
        bridgesTo: 'chat-completions',
        nativeEndpoint: '/v1/chat',
        requestShape: 'openai',
        responseShape: 'openai',
      }),
      translated(RERANK_ENDPOINT, {
        nativeEndpoint: '/v1/rerank',
        requestShape: 'cohere',
        responseShape: 'cohere',
      }),
      translated(EMBEDDINGS_ENDPOINT, {
        nativeEndpoint: '/v2/embed',
        requestShape: 'openai',
        responseShape: 'openai',
      }),
    ],
    ['streaming', 'usage-metadata'],
  ),
  catalog: GATEWAY_CHAT_PROVIDER_MODEL_CATALOG.cohere,
};

const GEMINI_CAPABILITIES = capabilities(
  [
    translated(CHAT_COMPLETIONS_ENDPOINT, {
      nativeEndpoint: ':generateContent',
      requestShape: 'openai',
      responseShape: 'openai',
    }),
    translated(RESPONSES_ENDPOINT, {
      bridgesTo: 'chat-completions',
      nativeEndpoint: ':generateContent',
      requestShape: 'openai',
      responseShape: 'openai',
    }),
    translated(EMBEDDINGS_ENDPOINT, {
      nativeEndpoint: ':batchEmbedContents',
      requestShape: 'openai',
      responseShape: 'openai',
    }),
  ],
  [
    'streaming',
    'tool-calling',
    'json-mode',
    'structured-outputs',
    'vision-input',
    'usage-metadata',
  ],
);

export const GEMINI_PROVIDER_MANIFEST: GatewayProviderManifest = {
  provider: 'gemini',
  displayName: 'Gemini',
  defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
  priority: 35,
  authScheme: { kind: 'header', name: 'x-goog-api-key' },
  openAICompatible: false,
  modelPatterns: [/^gemini-/i],
  capabilities: GEMINI_CAPABILITIES,
  aliases: GATEWAY_PROVIDER_ALIASES.gemini,
  catalog: GATEWAY_CHAT_PROVIDER_MODEL_CATALOG.gemini,
};

export const GEMINI_ENTERPRISE_PROVIDER_MANIFEST: GatewayProviderManifest = {
  ...GEMINI_PROVIDER_MANIFEST,
  provider: 'gemini-enterprise',
  displayName: 'Gemini Enterprise',
  defaultBaseUrl:
    'https://us-central1-aiplatform.googleapis.com/v1/projects/example/locations/us-central1/publishers/google',
  priority: 36,
  authScheme: { kind: 'bearer' },
  modelPatterns: [],
  capabilities: {
    ...GEMINI_CAPABILITIES,
    features: [...GEMINI_CAPABILITIES.features, 'custom-base-url'],
  },
  aliases: GATEWAY_PROVIDER_ALIASES['gemini-enterprise'],
  catalog: GATEWAY_CHAT_PROVIDER_MODEL_CATALOG['gemini-enterprise'],
  customBaseUrl: true,
  requiresBaseUrl: true,
};

const DECISION_PROVIDER_CAPABILITIES = capabilities([DECISIONS_ENDPOINT], ['usage-metadata']);

export const LIQUID_PROVIDER_MANIFEST: GatewayProviderManifest = {
  provider: 'liquid',
  displayName: 'Liquid AI',
  defaultBaseUrl: 'https://api.liquid.ai/decisions',
  priority: 160,
  authScheme: { kind: 'bearer' },
  openAICompatible: false,
  modelPatterns: LIQUID_MODEL_PATTERNS,
  capabilities: DECISION_PROVIDER_CAPABILITIES,
  aliases: GATEWAY_PROVIDER_ALIASES.liquid,
  catalog: {
    ...GATEWAY_DECISION_PROVIDER_MODEL_CATALOG.liquid!,
    note: 'Decision models use the System One API. This provider does not route chat models.',
  },
};

export const FASTINO_PROVIDER_MANIFEST: GatewayProviderManifest = {
  provider: 'fastino',
  displayName: 'Fastino',
  defaultBaseUrl: 'https://api.fastino.ai',
  priority: 161,
  authScheme: { kind: 'bearer' },
  openAICompatible: false,
  modelPatterns: FASTINO_MODEL_PATTERNS,
  capabilities: DECISION_PROVIDER_CAPABILITIES,
  aliases: GATEWAY_PROVIDER_ALIASES.fastino,
  catalog: {
    ...GATEWAY_DECISION_PROVIDER_MODEL_CATALOG.fastino!,
    note: 'Decision models use the System One API. The public model id is forwarded as fastino/glide.',
  },
};

export const TYPESAFE_PROVIDER_MANIFEST: GatewayProviderManifest = {
  provider: 'typesafe',
  displayName: 'Typesafe',
  defaultBaseUrl: 'https://api.typesafe.ai',
  priority: 162,
  authScheme: { kind: 'bearer' },
  openAICompatible: false,
  modelPatterns: TYPESAFE_MODEL_PATTERNS,
  capabilities: DECISION_PROVIDER_CAPABILITIES,
  aliases: GATEWAY_PROVIDER_ALIASES.typesafe,
  catalog: {
    ...GATEWAY_DECISION_PROVIDER_MODEL_CATALOG.typesafe!,
    note: 'jev-latest resolves to the current Typesafe Jev release.',
  },
};

export const SUBQ_PROVIDER_MANIFEST: GatewayProviderManifest = {
  provider: 'subq',
  displayName: 'SubQ',
  defaultBaseUrl: 'https://api.subq.ai',
  priority: 163,
  authScheme: { kind: 'bearer' },
  openAICompatible: false,
  modelPatterns: SUBQ_MODEL_PATTERNS,
  capabilities: DECISION_PROVIDER_CAPABILITIES,
  aliases: GATEWAY_PROVIDER_ALIASES.subq,
  catalog: {
    ...GATEWAY_DECISION_PROVIDER_MODEL_CATALOG.subq!,
    note: 'SubQ Snap decision models use the System One API. Text generation is not routed.',
  },
};

export const SYSTEMONE_PROVIDER_MANIFEST: GatewayProviderManifest = {
  provider: 'systemone',
  displayName: 'SystemOne-compatible',
  defaultBaseUrl: 'https://api.example.com',
  priority: 840,
  authScheme: { kind: 'bearer' },
  openAICompatible: false,
  modelPatterns: [],
  capabilities: DECISION_PROVIDER_CAPABILITIES,
  aliases: GATEWAY_PROVIDER_ALIASES.systemone,
  catalog: GATEWAY_DECISION_PROVIDER_MODEL_CATALOG.systemone!,
  customBaseUrl: true,
  requiresBaseUrl: true,
};

const OPENAI_COMPATIBLE_PROVIDER_MANIFESTS: readonly GatewayProviderManifest[] = [
  createOpenAICompatibleProviderManifest({
    provider: 'openai',
    displayName: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    priority: 10,
    modelPatterns: OPENAI_MODEL_PATTERNS,
    capabilities: OPENAI_OFFICIAL_CAPABILITIES,
  }),
  createOpenAICompatibleProviderManifest({
    provider: 'openrouter',
    displayName: 'OpenRouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    priority: 30,
    headers: {
      'HTTP-Referer': 'https://provon.dev',
      'X-OpenRouter-Title': 'Provon',
    },
  }),
  createOpenAICompatibleProviderManifest({
    provider: 'groq',
    displayName: 'Groq',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    priority: 40,
    modelPatterns: GROQ_MODEL_PATTERNS,
  }),
  createOpenAICompatibleProviderManifest({
    provider: 'mistral',
    displayName: 'Mistral',
    defaultBaseUrl: 'https://api.mistral.ai/v1',
    priority: 50,
    modelPatterns: MISTRAL_MODEL_PATTERNS,
  }),
  createOpenAICompatibleProviderManifest({
    provider: 'deepseek',
    displayName: 'DeepSeek',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    priority: 60,
    modelPatterns: DEEPSEEK_MODEL_PATTERNS,
  }),
  createOpenAICompatibleProviderManifest({
    provider: 'together',
    displayName: 'Together AI',
    defaultBaseUrl: 'https://api.together.xyz/v1',
    priority: 65,
  }),
  createOpenAICompatibleProviderManifest({
    provider: 'fireworks',
    displayName: 'Fireworks AI',
    defaultBaseUrl: 'https://api.fireworks.ai/inference/v1',
    priority: 66,
  }),
  createOpenAICompatibleProviderManifest({
    provider: 'nvidia',
    displayName: 'NVIDIA',
    defaultBaseUrl: 'https://integrate.api.nvidia.com/v1',
    priority: 66.5,
    modelPatterns: NVIDIA_MODEL_PATTERNS,
    capabilities: NVIDIA_NIM_CAPABILITIES,
    customBaseUrl: true,
  }),
  createOpenAICompatibleProviderManifest({
    provider: 'cerebras',
    displayName: 'Cerebras',
    defaultBaseUrl: 'https://api.cerebras.ai/v1',
    priority: 67,
  }),
  createOpenAICompatibleProviderManifest({
    provider: 'sambanova',
    displayName: 'SambaNova',
    defaultBaseUrl: 'https://api.sambanova.ai/v1',
    priority: 68,
  }),
  createOpenAICompatibleProviderManifest({
    provider: 'mimo',
    displayName: 'MiMo',
    defaultBaseUrl: 'https://api.xiaomimimo.com/v1',
    priority: 70,
    modelPatterns: MIMO_MODEL_PATTERNS,
  }),
  createOpenAICompatibleProviderManifest({
    provider: 'kimi',
    displayName: 'Kimi',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    priority: 80,
    modelPatterns: KIMI_MODEL_PATTERNS,
  }),
  createOpenAICompatibleProviderManifest({
    provider: 'doubao',
    displayName: 'Doubao',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    priority: 90,
    modelPatterns: DOUBAO_MODEL_PATTERNS,
  }),
  createOpenAICompatibleProviderManifest({
    provider: 'minimax',
    displayName: 'MiniMax',
    defaultBaseUrl: 'https://api.minimax.chat/v1',
    priority: 100,
    modelPatterns: MINIMAX_MODEL_PATTERNS,
  }),
  createOpenAICompatibleProviderManifest({
    provider: 'qwen',
    displayName: 'Qwen',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    priority: 110,
    modelPatterns: QWEN_MODEL_PATTERNS,
  }),
  createOpenAICompatibleProviderManifest({
    provider: 'zai',
    displayName: 'GLM',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    priority: 120,
    modelPatterns: ZAI_MODEL_PATTERNS,
  }),
  createOpenAICompatibleProviderManifest({
    provider: 'xai',
    displayName: 'xAI',
    defaultBaseUrl: 'https://api.x.ai/v1',
    priority: 130,
    modelPatterns: XAI_MODEL_PATTERNS,
  }),
  createOpenAICompatibleProviderManifest({
    provider: 'perplexity',
    displayName: 'Perplexity',
    defaultBaseUrl: 'https://api.perplexity.ai',
    priority: 140,
    modelPatterns: PERPLEXITY_MODEL_PATTERNS,
  }),
  createOpenAICompatibleProviderManifest({
    provider: 'stepfun',
    displayName: 'StepFun',
    defaultBaseUrl: 'https://api.stepfun.ai/v1',
    priority: 150,
    modelPatterns: STEPFUN_MODEL_PATTERNS,
  }),
  createOpenAICompatibleProviderManifest({
    provider: 'openai-compatible',
    displayName: 'OpenAI-compatible',
    defaultBaseUrl: 'https://example.invalid/v1',
    priority: 850,
    capabilities: capabilities(
      [
        ...OPENAI_COMPATIBLE_CORE_CAPABILITIES.endpoints,
        IMAGE_GENERATIONS_ENDPOINT,
        IMAGE_EDITS_ENDPOINT,
        IMAGE_VARIATIONS_ENDPOINT,
        VIDEO_EXTENSIONS_ENDPOINT,
        VIDEO_EDITS_ENDPOINT,
        VIDEOS_ENDPOINT,
      ],
      [...OPENAI_COMPATIBLE_CORE_CAPABILITIES.features, 'custom-base-url'],
    ),
    customBaseUrl: true,
    requiresBaseUrl: true,
  }),
];

export const PRESET_GATEWAY_PROVIDER_MANIFESTS: readonly GatewayProviderManifest[] = [
  OPENAI_COMPATIBLE_PROVIDER_MANIFESTS[0]!,
  ANTHROPIC_PROVIDER_MANIFEST,
  AZURE_PROVIDER_MANIFEST,
  OPENAI_COMPATIBLE_PROVIDER_MANIFESTS[1]!,
  GEMINI_PROVIDER_MANIFEST,
  GEMINI_ENTERPRISE_PROVIDER_MANIFEST,
  CLOUDFLARE_PROVIDER_MANIFEST,
  COHERE_PROVIDER_MANIFEST,
  LIQUID_PROVIDER_MANIFEST,
  FASTINO_PROVIDER_MANIFEST,
  TYPESAFE_PROVIDER_MANIFEST,
  SUBQ_PROVIDER_MANIFEST,
  SYSTEMONE_PROVIDER_MANIFEST,
  ...OPENAI_COMPATIBLE_PROVIDER_MANIFESTS.slice(2),
];

export function createOpenAICompatibleProviderManifest(input: {
  provider: GatewayProvider;
  displayName: string;
  defaultBaseUrl: string;
  priority: number;
  modelPatterns?: RegExp[];
  capabilities?: GatewayProviderCapabilities;
  headers?: Record<string, string>;
  customBaseUrl?: boolean;
  requiresBaseUrl?: boolean;
}): GatewayProviderManifest {
  return {
    provider: input.provider,
    displayName: input.displayName,
    defaultBaseUrl: input.defaultBaseUrl,
    priority: input.priority,
    authScheme: { kind: 'bearer', ...(input.headers ? { headers: input.headers } : {}) },
    openAICompatible: true,
    modelPatterns: input.modelPatterns ?? [],
    capabilities: input.capabilities ?? OPENAI_COMPATIBLE_CORE_CAPABILITIES,
    ...(GATEWAY_PROVIDER_ALIASES[input.provider]
      ? { aliases: GATEWAY_PROVIDER_ALIASES[input.provider] }
      : {}),
    ...(GATEWAY_CHAT_PROVIDER_MODEL_CATALOG[input.provider]
      ? { catalog: GATEWAY_CHAT_PROVIDER_MODEL_CATALOG[input.provider] }
      : {}),
    ...(input.customBaseUrl !== undefined ? { customBaseUrl: input.customBaseUrl } : {}),
    ...(input.requiresBaseUrl !== undefined ? { requiresBaseUrl: input.requiresBaseUrl } : {}),
  };
}
