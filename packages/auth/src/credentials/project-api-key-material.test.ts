import { describe, expect, it } from 'vitest';
import { createProjectApiKeyMaterial, hashProjectApiKey } from './project-api-key-material.js';

describe('createProjectApiKeyMaterial', () => {
  it('generates alphanumeric secret key material after the sk_provon prefix', async () => {
    const material = await createProjectApiKeyMaterial();

    expect(material.secretKey).toMatch(/^sk_provon_[0-9A-Za-z]{32}$/u);
    expect(material.maskedSecretKey).toContain('...');
    expect(material.secretKeyHash.length).toBeGreaterThan(0);
  });

  it('digests the secret with the same function used on the resolve path', async () => {
    const material = await createProjectApiKeyMaterial();
    await expect(hashProjectApiKey(material.secretKey)).resolves.toBe(material.secretKeyHash);
  });
});
