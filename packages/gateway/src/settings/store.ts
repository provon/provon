import type { GatewayIntegrationConfig, GatewaySettingsRecord } from './schema.js';

export interface GatewaySettingsStore {
  get(input: { projectId: string }): Promise<GatewaySettingsRecord | null>;
  getEncryptedSecret(input: { projectId: string }): Promise<string | null>;
  upsert(input: {
    projectId: string;
    enabled: boolean;
    config: GatewayIntegrationConfig;
    encryptedSecret: string | null | undefined;
  }): Promise<GatewaySettingsRecord>;
  delete(input: { projectId: string }): Promise<void>;
}
