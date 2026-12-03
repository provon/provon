import type { GatewayProvider } from './types.js';

/**
 * Customer-facing provider names that resolve to a preset provider. The
 * manifest registry owns identity: these aliases are read only while building
 * provider manifests, never by model catalog data.
 */
export const GATEWAY_PROVIDER_ALIASES: Partial<Record<GatewayProvider, readonly string[]>> = {
  gemini: ['google', 'google-ai-studio'],
  cloudflare: ['workers-ai', 'workers_ai', 'cloudflare-ai', 'cloudflare-workers-ai'],
  xai: ['x', 'grok', 'x-ai'],
  fireworks: ['fireworks-ai'],
  nvidia: ['nvidia-nim', 'nvidia_nim', 'nim'],
  sambanova: ['samba-nova'],
  mimo: ['mino', 'xiaomi'],
  zai: ['glm', 'zhipu'],
  stepfun: ['step'],
  liquid: ['liquid-ai', 'liquid_ai'],
  fastino: ['fastino-ai'],
  typesafe: ['jev', 'type-safe'],
  subq: ['subq-ai', 'subquadratic'],
  systemone: ['system-one', 'systemone-compatible'],
};
