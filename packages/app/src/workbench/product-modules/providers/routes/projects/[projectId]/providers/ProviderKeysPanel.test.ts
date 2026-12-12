import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./ProviderKeysPanel.svelte', import.meta.url), 'utf8');

describe('provider health probe wiring', () => {
  it('supports decision providers in the custom create form', () => {
    // The gating derived flag must not exclude custom (systemone) providers.
    expect(source).toContain(
      "const healthProbeSupported = $derived(\n    (providerOption.endpoints ?? []).includes('decisions'),\n  );",
    );
    expect(source).not.toContain('&& !createsCustomProvider');
  });

  it('resolves the probe base from the custom endpoint field', () => {
    expect(source).toContain(
      'resolveCustomHealthProbeBaseUrl(customEndpointMode, customEndpointUrl())',
    );
  });

  it('renders a Check health control in both the built-in and custom forms', () => {
    const matches = source.match(/onclick=\{handleCheckHealth\}/g) ?? [];
    expect(matches).toHaveLength(2);
    expect(source).toContain('import {\n    resolveCustomHealthProbeBaseUrl,');
  });
});
