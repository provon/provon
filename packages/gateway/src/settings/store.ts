import type { GatewayIntegrationConfig, GatewaySettingsRecord } from './schema.js';

/**
 * Persistence port for gateway settings. The config type is generic because the
 * stored document composes the gateway slice with capability-owned slices (for
 * example guardrails); gateway itself only owns {@link GatewayIntegrationConfig}.
 */
export interface GatewaySettingsStore<TConfig = GatewayIntegrationConfig> {
  get(input: { projectId: string }): Promise<GatewaySettingsRecord<TConfig> | null>;
  getEncryptedSecret(input: { projectId: string }): Promise<string | null>;
  upsert(input: {
    projectId: string;
    enabled: boolean;
    config: TConfig;
    encryptedSecret: string | null | undefined;
  }): Promise<GatewaySettingsRecord<TConfig>>;
  delete(input: { projectId: string }): Promise<void>;
}
