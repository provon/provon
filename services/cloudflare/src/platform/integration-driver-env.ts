/**
 * Bindings for the synthetic integration-driver Worker declared in
 * `wrangler.integration-driver.toml`. Worker targets are injected from the
 * configs under test by scripts/cloudflare/integration.ts.
 */
export interface IntegrationDriverWorkerEnv {
  PROVON_TEST_API: Fetcher;
  PROVON_TEST_OTLP: Fetcher;
  PROVON_TEST_GATEWAY: Fetcher;
  PROVON_TEST_MCP: Fetcher;
  PROVON_TEST_TELEMETRY_PIPELINE: Fetcher;
  PROVON_TEST_DIAGNOSTICS: Fetcher;
  PROVON_TEST_MAINTENANCE: Fetcher;
  PROVON_TEST_TELEMETRY: Fetcher;
}
