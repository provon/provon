/**
 * Built-in gateway plugin id vocabulary shared by the composition root
 * (`registry.ts`) and every plugin factory. Keeping the literals and their
 * derived union in this leaf-neutral module lets the factories reference the
 * id type without depending on the registry back, so the type graph does not
 * feed back into the composition root.
 */
export const BUILTIN_GATEWAY_PLUGIN_IDS = [
  'provon.availability',
  'provon.cache.exact',
  'provon.usage-limits',
  'provon.observability-config',
  'provon.guard.input',
  'provon.guard.output',
  'provon.guard.admission',
  'provon.response-transform',
  'provon.settlement-telemetry',
  'provon.usage-capture',
  'provon.model-capability-admission',
  'provon.model-credit-reservation',
] as const;

export type BuiltinGatewayPluginId = (typeof BUILTIN_GATEWAY_PLUGIN_IDS)[number];
