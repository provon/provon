import type { GatewayProviderManifestRegistry } from '@provon/gateway/providers/manifest-registry';
import type { GatewaySettingsStore } from '@provon/gateway/settings/store';
import { normalizeGatewaySettingsDocument, type GatewaySettingsDocument } from './document.js';

/** Raw persisted config JSON as stored by the meta-store adapter. */
export type RawGatewaySettingsConfig = Record<string, unknown>;

/**
 * Assembly mapping between the raw persistence adapter and the composed
 * gateway + capability document.
 *
 * The Drizzle store only persists `config_json` verbatim and must not depend on
 * the guardrails slice; this wrapper applies
 * {@link normalizeGatewaySettingsDocument} on read (so legacy rows missing
 * capability slices get their safe defaults) and on write (so the canonical
 * shape is what reaches disk). The use-case service and runtime resolver see a
 * fully materialized {@link GatewaySettingsDocument}.
 */
export function createDocumentGatewaySettingsStore(
  rawStore: GatewaySettingsStore<RawGatewaySettingsConfig>,
  providerRegistry?: GatewayProviderManifestRegistry,
): GatewaySettingsStore<GatewaySettingsDocument> {
  const normalize = (value: unknown) => normalizeGatewaySettingsDocument(value, providerRegistry);

  return {
    async get(input) {
      const record = await rawStore.get(input);
      return record ? { ...record, config: normalize(record.config) } : null;
    },
    getEncryptedSecret(input) {
      return rawStore.getEncryptedSecret(input);
    },
    async upsert(input) {
      const config = normalize(input.config);
      const saved = await rawStore.upsert({
        ...input,
        config: config as unknown as RawGatewaySettingsConfig,
      });
      return { ...saved, config: normalize(saved.config) };
    },
    delete(input) {
      return rawStore.delete(input);
    },
  };
}
