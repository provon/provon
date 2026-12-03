import { describe, expect, it } from 'vitest';
import { anthropicTranslationFixtures } from './anthropic/__fixtures__/messages.js';
import { azureTranslationFixtures } from './azure/__fixtures__/deployments.js';
import { cloudflareTranslationFixtures } from './cloudflare/__fixtures__/workers-inference.js';
import { cohereTranslationFixtures } from './cohere/__fixtures__/chat-embeddings-rerank.js';
import { presetGatewayProviderDrivers } from './drivers.js';
import { geminiTranslationFixtures } from './gemini/__fixtures__/generate-content.js';
import { openAICompatibleTranslationFixtures } from './openai-compatible/__fixtures__/chat-media.js';

const fixtures = [
  ...openAICompatibleTranslationFixtures,
  ...anthropicTranslationFixtures,
  ...azureTranslationFixtures,
  ...cloudflareTranslationFixtures,
  ...cohereTranslationFixtures,
  ...geminiTranslationFixtures,
];

describe('Gateway provider driver table', () => {
  it('keeps a conformance fixture for every translated endpoint of every driver', () => {
    const drivers = presetGatewayProviderDrivers;
    const covered = fixtures.flatMap((fixture) => {
      const driver = drivers.find((candidate) => candidate.manifest.provider === fixture.provider);
      return driver ? [{ translator: driver.adapter, endpoint: fixture.endpoint }] : [];
    });

    for (const driver of drivers) {
      for (const endpoint of driver.manifest.capabilities.endpoints.filter(
        (candidate) => candidate.translated,
      )) {
        expect(
          covered.some(
            (entry) => entry.translator === driver.adapter && entry.endpoint === endpoint.endpoint,
          ),
          `${driver.manifest.provider}:${endpoint.endpoint}`,
        ).toBe(true);
      }
    }
  });

  it('registers every preset manifest with exactly one driver', () => {
    const drivers = presetGatewayProviderDrivers;
    const providerIds = drivers.map((driver) => driver.manifest.provider);

    expect(new Set(providerIds).size).toBe(providerIds.length);
    for (const driver of drivers) {
      expect(driver.id, driver.manifest.provider).toBe(driver.manifest.provider);
      expect(driver.adapter.path).toBeTypeOf('function');
      expect(driver.adapter.body).toBeTypeOf('function');
      expect(driver.adapter.mapResponse).toBeTypeOf('function');
    }
  });
});
