/**
 * Safe gateway configuration facts for the project topology; contains no
 * credentials or traffic data. Capability-owned facts (for example the
 * guardrails mode) are composed by the API layer into its own topology type.
 */
export interface GatewaySystemTopology {
  gatewayEnabled: boolean;
  autoRouterEnabled: boolean;
  modelPolicyCount: number;
  configuredProviderCount: number;
  readyProviderCount: number;
  traceCaptureMode: 'off' | 'all' | 'filtered';
}
