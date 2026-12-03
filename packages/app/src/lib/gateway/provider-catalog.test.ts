import { describe, expect, it } from 'vitest';
import {
  inferGatewayModelOption,
  findGatewayModelSelectionOption,
  gatewayModelRoute,
  normalizeGatewayProviderKey,
  type GatewayProviderCatalog,
} from './provider-catalog';

describe('gateway provider catalog client helpers', () => {
  const catalog: GatewayProviderCatalog = {
    providers: [
      {
        value: 'openai',
        label: 'OpenAI',
        iconHref: '/icons/openai.svg',
        exampleModel: 'gpt-5-mini',
        baseUrlPlaceholder: 'Default: https://api.openai.com/v1',
        pricingProviders: ['external'],
        modelPatterns: [{ source: '^tts-', flags: 'i' }],
        models: [{ id: 'gpt-5-mini', label: 'GPT-5 mini' }],
      },
      {
        value: 'xai',
        label: 'xAI',
        iconHref: '/icons/xai.svg',
        exampleModel: 'grok-4',
        baseUrlPlaceholder: 'Default: https://api.x.ai/v1',
        aliases: ['x-ai'],
        modelPatterns: [{ source: '^grok-', flags: 'i' }],
        models: [{ id: 'grok-4', label: 'Grok 4' }],
      },
      {
        value: 'gemini',
        label: 'Gemini',
        iconHref: '/icons/gemini.svg',
        exampleModel: 'gemini-2.5-flash',
        baseUrlPlaceholder: 'Default: https://generativelanguage.googleapis.com/v1beta',
        aliases: ['google-ai-studio'],
        models: [{ id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' }],
      },
      {
        value: 'azure',
        label: 'Azure',
        iconHref: '/icons/azure.svg',
        exampleModel: 'gpt-4o-mini',
        baseUrlPlaceholder: 'https://{resource}.openai.azure.com',
        pricingProviders: ['external'],
        models: [{ id: 'gpt-4o-mini', label: 'GPT-4o mini deployment' }],
      },
      {
        value: 'qwen',
        label: 'Qwen',
        iconHref: '/icons/qwen.svg',
        exampleModel: 'qwen3.6-plus',
        baseUrlPlaceholder: 'Default: https://dashscope.aliyuncs.com/compatible-mode/v1',
        pricingProviders: ['external'],
        models: [{ id: 'qwen3.6-plus', label: 'Qwen 3.6 Plus' }],
      },
      {
        value: 'together',
        label: 'Together AI',
        iconHref: '/icons/together.svg',
        exampleModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
        baseUrlPlaceholder: 'Default: https://api.together.xyz/v1',
        models: [{ id: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', label: 'Llama 3.3 70B' }],
      },
    ],
  };

  it('preserves official model namespaces and bare Auto route values', () => {
    expect(gatewayModelRoute('provon', 'provon/deepseek-flash')).toBe('provon/deepseek-flash');
    expect(gatewayModelRoute('provon', 'deepseek-flash')).toBe('provon/deepseek-flash');
    expect(gatewayModelRoute('', 'auto')).toBe('auto');
    const options = [
      {
        value: 'auto',
        provider: '',
        providerLabel: 'Auto Router',
        model: 'auto',
        modelLabel: 'Auto',
        iconHref: '/icons/provon.svg',
        status: 'ready' as const,
        source: 'auto-router' as const,
      },
    ];
    expect(findGatewayModelSelectionOption(options, 'AUTO')?.value).toBe('auto');
    expect(findGatewayModelSelectionOption(options, 'provon/auto')).toBeNull();
    expect(findGatewayModelSelectionOption(options, 'openai/auto')).toBeNull();
  });

  it('normalizes provider aliases from the server catalog', () => {
    expect(normalizeGatewayProviderKey(catalog, 'x-ai')).toBe('xai');
    expect(normalizeGatewayProviderKey(catalog, 'google-ai-studio')).toBe('gemini');
  });

  it('infers model options from catalog model patterns', () => {
    expect(inferGatewayModelOption(catalog, 'tts-1')?.provider).toBe('openai');
    expect(inferGatewayModelOption(catalog, 'x-ai/grok-4')?.provider).toBe('xai');
  });
});
