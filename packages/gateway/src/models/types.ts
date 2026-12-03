import type { GatewayProviderModelCatalogEntry } from '../providers/types.js';

type GatewayProviderModelSource = 'catalog' | 'upstream' | 'project_custom';

export interface GatewayProviderModelDefinition extends GatewayProviderModelCatalogEntry {
  source?: GatewayProviderModelSource;
  catalogVisible?: boolean;
}
