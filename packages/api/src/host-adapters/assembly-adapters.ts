import type { AuthAssemblyAdapters } from './auth-adapters.js';
import type { StoreAssemblyAdapters } from './store-adapters.js';
import type { GatewayAssemblyAdapters } from './gateway-adapters.js';
import type { ObservabilityServicesAdapters } from './observability-adapters.js';

export interface ApiAssemblyAdapters
  extends
    AuthAssemblyAdapters,
    StoreAssemblyAdapters,
    ObservabilityServicesAdapters,
    GatewayAssemblyAdapters {}
