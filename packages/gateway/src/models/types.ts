import type { GatewayProviderModelCatalogEntry } from '../providers/types.js';

type GatewayProviderModelSource = 'catalog' | 'upstream' | 'org_custom';

export interface GatewayProviderModelDefinition extends GatewayProviderModelCatalogEntry {
  source?: GatewayProviderModelSource;
  catalogVisible?: boolean;
}
