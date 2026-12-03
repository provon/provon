import { lookup } from 'node:dns/promises';
import type { Client } from '@libsql/client';
import { createDeploymentProviderRegistry } from '@provon/gateway/providers/registry';
import type { GatewayBaseUrlPolicy } from '@provon/gateway/providers/base-url-policy';
import { createOtlpProtobufDecoders } from '@provon/observability/otlp/protobuf';
import { createMcpGuardrail } from '@provon/mcp/guardrail';
import type { McpGuardrail } from '@provon/mcp/guardrail';
import { createHostedToolRegistry } from '@provon/mcp/hosted';
import { createNodeMcpConnectionPool } from './platform/mcp/index.js';
import { createDuckDBConnectionManager } from './platform/duckdb/connections.js';
import { LocalFilesystemBlobStore } from './platform/filesystem/blob-store.js';
import { createStateBackends, type StateBackends } from './state-backends.js';
import type { ServerConfig } from './config/environment.js';
import { createApiAssemblyAdapters } from './api-adapters.js';

export interface CreateNodeServerResourcesOptions {
  readonly config: ServerConfig;
  readonly blobPath: string;
  readonly jobsClient: Client;
  readonly gatewayClient: Client;
  readonly authSecret: string;
}

export interface NodeServerResources {
  readonly blobStore: LocalFilesystemBlobStore;
  readonly duckDBConnections: ReturnType<typeof createDuckDBConnectionManager>;
  readonly otlpProtobufDecoders: ReturnType<typeof createOtlpProtobufDecoders>;
  readonly stateBackends: StateBackends;
  readonly gatewayTelemetryQueue: ReturnType<StateBackends['createGatewayTelemetryQueue']>;
  readonly gatewayProviderRegistry: ReturnType<typeof createDeploymentProviderRegistry>;
  readonly gatewayBaseUrlPolicy: GatewayBaseUrlPolicy;
  readonly apiAssemblyAdapters: ReturnType<typeof createApiAssemblyAdapters>;
  readonly mcpConnectionPool: ReturnType<typeof createNodeMcpConnectionPool>;
  readonly mcpHostedRegistry: ReturnType<typeof createHostedToolRegistry>;
  readonly mcpGuardrail: McpGuardrail;
}

export function createNodeServerResources(
  opts: CreateNodeServerResourcesOptions,
): NodeServerResources {
  const blobStore = new LocalFilesystemBlobStore(opts.blobPath);
  const duckDBConnections = createDuckDBConnectionManager();
  const otlpProtobufDecoders = createOtlpProtobufDecoders();
  const stateBackends = createStateBackends({
    jobsClient: opts.jobsClient,
    gatewayClient: opts.gatewayClient,
    ingestMaxPendingJobs: opts.config.otlp.maxPendingJobs,
  });
  const gatewayTelemetryQueue = stateBackends.createGatewayTelemetryQueue?.();
  const gatewayProviderRegistry = createDeploymentProviderRegistry(
    opts.config.managedProvider ? { managedModels: opts.config.managedProvider.modelIds } : {},
  );
  const mcpConnectionPool = createNodeMcpConnectionPool({
    outboundUrlPolicy: {
      resolveHostname: async (hostname) =>
        (await lookup(hostname, { all: true })).map((entry) => entry.address),
    },
  });
  // One shared outbound policy for the Gateway: it enforces the existing
  // public-URL policy at save time, target selection and manual redirect hops.
  // DNS lookup failures and empty/non-public answers fail closed; the lookup
  // itself is performed per attempt (no cached answers).
  const gatewayBaseUrlPolicy: GatewayBaseUrlPolicy = {
    resolveHostname: async (hostname) =>
      (await lookup(hostname, { all: true })).map((entry) => entry.address),
  };
  const mcpHostedRegistry = createHostedToolRegistry();
  // Fail-closed: createMcpGuardrail throws at composition time on nonsensical
  // limits, so a misconfigured tool gateway cannot silently ship an open gateway.
  const mcpGuardrail: McpGuardrail = createMcpGuardrail();
  const apiAssemblyAdapters = createApiAssemblyAdapters({
    credentialSecretKey: opts.authSecret,
    stateBackends,
    duckDBConnections,
    telemetryBackend: opts.config.telemetryBackend,
    ...(opts.config.telemetryReadConnections === undefined
      ? {}
      : { telemetryReadConnections: opts.config.telemetryReadConnections }),
    gatewayProviderRegistry,
    gatewayBaseUrlPolicy,
    ...(opts.config.managedProvider
      ? { managedProvider: opts.config.managedProvider.project }
      : {}),
  });

  return {
    blobStore,
    duckDBConnections,
    otlpProtobufDecoders,
    stateBackends,
    gatewayTelemetryQueue,
    gatewayProviderRegistry,
    gatewayBaseUrlPolicy,
    apiAssemblyAdapters,
    mcpConnectionPool,
    mcpHostedRegistry,
    mcpGuardrail,
  };
}
