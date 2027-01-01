import type { GatewayIntegrationConfig, GatewaySettingsRecord } from './schema.js';

/**
 * Persistence port for gateway settings. Settings belong to the organization:
 * one document applies to every project in it. The config type is generic
 * because the stored document composes the gateway slice with capability-owned
 * slices (for example guardrails); gateway itself only owns
 * {@link GatewayIntegrationConfig}.
 */
export interface GatewaySettingsStore<TConfig = GatewayIntegrationConfig> {
  get(input: { organizationId: string }): Promise<GatewaySettingsRecord<TConfig> | null>;
  getEncryptedSecret(input: { organizationId: string }): Promise<string | null>;
  upsert(input: {
    organizationId: string;
    enabled: boolean;
    config: TConfig;
    encryptedSecret: string | null | undefined;
  }): Promise<GatewaySettingsRecord<TConfig>>;
  delete(input: { organizationId: string }): Promise<void>;
}
