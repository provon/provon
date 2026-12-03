import type {
  GatewayProviderEndpoint,
  GatewayProviderFeature,
} from '@provon/gateway/providers/types';
import type { GatewayProviderKeyModelBindingSource } from '@provon/gateway/providers/keys';

export type GatewayProviderOption = {
  value: string;
  label: string;
  driverId?: string;
  providerKind?: 'preset' | 'custom';
  iconHref: string;
  exampleModel: string;
  models: GatewayModelCatalogEntry[];
  /** Endpoint families the provider's driver can serve. */
  endpoints?: GatewayProviderEndpoint[];
  baseUrlPlaceholder: string;
  aliases?: string[];
  modelPatterns?: GatewayProviderModelPattern[];
  pricingProviders?: string[];
  customBaseUrl?: boolean;
  /** Operator-managed provider: no key configuration, only model names are shown. */
  managed?: boolean;
  note?: string;
};

export type GatewayProviderModelPattern = {
  source: string;
  flags?: string;
};

export type GatewayProviderCatalog = {
  providers: GatewayProviderOption[];
};

export type GatewayModelCatalogEntry = {
  id: string;
  label: string;
  category?: GatewayModelCategory;
  description?: string;
  tags?: string[];
};

export type GatewayModelCategory =
  | 'text'
  | 'image'
  | 'embeddings'
  | 'audio'
  | 'video'
  | 'rerank'
  | 'moderation'
  | 'classification'
  | 'ocr'
  | 'document'
  | 'asr'
  | 'segmentation'
  | 'detection'
  | 'forecasting'
  | 'tts'
  | 'decision';

export type GatewayModelOption = {
  value: string;
  provider: string;
  providerLabel: string;
  model: string;
  modelLabel: string;
  iconHref: string;
  status?: GatewayModelSelectionStatus;
  source?: GatewayModelSelectionSource;
  targetId?: string;
  targetLabel?: string;
  endpointTypes?: GatewayProviderEndpoint[];
  features?: GatewayProviderFeature[];
  bindingSource?: GatewayProviderKeyModelBindingSource;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  pricingProfileId?: string | null;
  customModel?: boolean;
  category?: GatewayModelCategory;
  description?: string;
  tags?: string[];
  available?: boolean;
  disabledReason?: string;
};

export type GatewayModelSelectionStatus =
  | 'ready'
  | 'needs-setup'
  | 'unsupported'
  | 'custom-required';

export type GatewayModelSelectionSource =
  | 'catalog'
  | 'provider-key-binding'
  | 'auto-router'
  | 'custom-provider'
  | 'pinned';

export type GatewayModelSelectionGroupId =
  | 'auto'
  | 'ready'
  | 'custom'
  | 'needs-setup'
  | 'unsupported';

export type GatewayModelSelectionGroup = {
  id: GatewayModelSelectionGroupId;
  label: string;
  optionValues: string[];
};

export type GatewayModelSelectionProviderStatus = {
  provider: string;
  providerLabel: string;
  iconHref: string;
  status: 'ready' | 'needs-setup';
  readyTargetCount: number;
  modelCount: number;
  customModel: boolean;
  disabledReason?: string;
};

export type GatewayModelSelectionManifest = {
  endpoint: GatewayProviderEndpoint | null;
  features: GatewayProviderFeature[];
  options: GatewayModelOption[];
  groups: GatewayModelSelectionGroup[];
  providers: GatewayModelSelectionProviderStatus[];
};
