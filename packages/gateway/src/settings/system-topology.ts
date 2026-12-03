/** Safe configuration facts for the project topology; contains no credentials or traffic data. */
export interface GatewaySystemTopology {
  gatewayEnabled: boolean;
  guardrailMode: 'off' | 'audit' | 'enforce';
  autoRouterEnabled: boolean;
  modelPolicyCount: number;
  configuredProviderCount: number;
  readyProviderCount: number;
  traceCaptureMode: 'off' | 'all' | 'filtered';
}
