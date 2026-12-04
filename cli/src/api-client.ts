import {
  BaseApiClient,
  type CliApiClientOptions,
  type Query,
  type RawRequestInit,
} from './api-client/base-client.js';
import { WorkspaceApiClient } from './api-client/workspace-client.js';
import { DiagnosticsApiClient } from './api-client/diagnostics-client.js';
import { GatewayApiClient } from './api-client/gateway-client.js';
import { TelemetryApiClient } from './api-client/telemetry-client.js';
import { ProjectApiKeysClient } from './api-client/project-api-keys-client.js';
import { ConnectorsApiClient } from './api-client/connectors-client.js';
import { McpApiClient } from './api-client/mcp-client.js';
import { resolveApiClientOptions } from './api-client/auth.js';

export type { CliApiClientOptions, Query, RawRequestInit };
export { resolveApiClientOptions };

/**
 * Unified facade over all domain-specific API clients.
 *
 * The implementation is split by domain in `api-client/`. This class remains the
 * single dependency injected into commands and forwards calls to the appropriate
 * domain client, preserving the existing set of command-call methods.
 */
export class CliApiClient extends BaseApiClient {
  readonly workspace = new WorkspaceApiClient(this.opts);
  readonly diagnostics = new DiagnosticsApiClient(this.opts);
  readonly gateway = new GatewayApiClient(this.opts);
  readonly telemetry = new TelemetryApiClient(this.opts);
  readonly projectApiKeys = new ProjectApiKeysClient(this.opts);
  readonly connectors = new ConnectorsApiClient(this.opts);
  readonly mcp = new McpApiClient(this.opts);

  // --- Workspace / project --------------------------------------------------

  listProjects<T>(): Promise<T> {
    return this.workspace.listProjects<T>();
  }

  listOrganizations<T>(): Promise<T> {
    return this.workspace.listOrganizations<T>();
  }

  createOrganization<T>(body: Record<string, unknown>): Promise<T> {
    return this.workspace.createOrganization<T>(body);
  }

  getOrganization<T>(organizationId: string): Promise<T> {
    return this.workspace.getOrganization<T>(organizationId);
  }

  updateOrganization<T>(organizationId: string, body: Record<string, unknown>): Promise<T> {
    return this.workspace.updateOrganization<T>(organizationId, body);
  }

  createOrganizationInvitation<T>(
    organizationId: string,
    body: Record<string, unknown>,
  ): Promise<T> {
    return this.workspace.createOrganizationInvitation<T>(organizationId, body);
  }

  revokeOrganizationInvitation<T>(organizationId: string, invitationId: string): Promise<T> {
    return this.workspace.revokeOrganizationInvitation<T>(organizationId, invitationId);
  }

  updateOrganizationMemberRole<T>(
    organizationId: string,
    memberId: string,
    body: Record<string, unknown>,
  ): Promise<T> {
    return this.workspace.updateOrganizationMemberRole<T>(organizationId, memberId, body);
  }

  removeOrganizationMember<T>(organizationId: string, memberId: string): Promise<T> {
    return this.workspace.removeOrganizationMember<T>(organizationId, memberId);
  }

  createProject<T>(body: Record<string, unknown>): Promise<T> {
    return this.workspace.createProject<T>(body);
  }

  getProject<T>(projectId: string): Promise<T> {
    return this.workspace.getProject<T>(projectId);
  }

  updateProject<T>(projectId: string, body: Record<string, unknown>): Promise<T> {
    return this.workspace.updateProject<T>(projectId, body);
  }

  deleteProject<T>(projectId: string): Promise<T> {
    return this.workspace.deleteProject<T>(projectId);
  }

  setProjectMemberRole<T>(
    projectId: string,
    userId: string,
    body: Record<string, unknown>,
  ): Promise<T> {
    return this.workspace.setProjectMemberRole<T>(projectId, userId, body);
  }

  removeProjectMemberRole<T>(projectId: string, userId: string): Promise<T> {
    return this.workspace.removeProjectMemberRole<T>(projectId, userId);
  }

  // --- Diagnostics / findings -----------------------------------------------

  listFindings<T>(query: Query): Promise<T> {
    return this.diagnostics.listFindings<T>(query);
  }

  getFinding<T>(findingId: string): Promise<T> {
    return this.diagnostics.getFinding<T>(findingId);
  }

  updateFinding<T>(findingId: string, body: Record<string, unknown>): Promise<T> {
    return this.diagnostics.updateFinding<T>(findingId, body);
  }

  startFindingHandoff<T>(
    findingId: string,
    body: { provider: string; destination?: Record<string, string> },
  ): Promise<T> {
    return this.diagnostics.startFindingHandoff<T>(findingId, body);
  }

  listFindingWorkItems<T>(findingId: string): Promise<T> {
    return this.diagnostics.listFindingWorkItems<T>(findingId);
  }

  getFindingWorkItem<T>(findingId: string, workItemId: string): Promise<T> {
    return this.diagnostics.getFindingWorkItem<T>(findingId, workItemId);
  }

  getDiagnosticRule<T>(ruleId: string): Promise<T> {
    return this.diagnostics.getDiagnosticRule<T>(ruleId);
  }

  syncFindingWorkItem<T>(findingId: string, workItemId: string): Promise<T> {
    return this.diagnostics.syncFindingWorkItem<T>(findingId, workItemId);
  }

  retryFindingHandoff<T>(findingId: string, handoffId: string): Promise<T> {
    return this.diagnostics.retryFindingHandoff<T>(findingId, handoffId);
  }

  replaceFindingWorkItem<T>(
    findingId: string,
    workItemId: string,
    body: Record<string, unknown>,
  ): Promise<T> {
    return this.diagnostics.replaceFindingWorkItem<T>(findingId, workItemId, body);
  }

  abandonFindingHandoff<T>(findingId: string, handoffId: string): Promise<T> {
    return this.diagnostics.abandonFindingHandoff<T>(findingId, handoffId);
  }

  getDiagnosticRun<T>(conversationId: string, revision: string): Promise<T> {
    return this.diagnostics.getDiagnosticRun<T>(conversationId, revision);
  }

  discoverLatestFindings<T>(): Promise<T> {
    return this.diagnostics.discoverLatestFindings<T>();
  }

  enqueueDiagnosticAnalysisForConversation<T>(body: Record<string, unknown>): Promise<T> {
    return this.diagnostics.enqueueDiagnosticAnalysisForConversation<T>(body);
  }

  listDiagnosticRules<T>(): Promise<T> {
    return this.diagnostics.listDiagnosticRules<T>();
  }

  updateDiagnosticRule<T>(ruleId: string, body: Record<string, unknown>): Promise<T> {
    return this.diagnostics.updateDiagnosticRule<T>(ruleId, body);
  }

  enqueueDiagnosticRuleBackfill<T>(ruleId: string, body: Record<string, unknown>): Promise<T> {
    return this.diagnostics.enqueueDiagnosticRuleBackfill<T>(ruleId, body);
  }

  // --- Gateway --------------------------------------------------------------

  getGatewayCapabilityMatrix<T>(query: Query): Promise<T> {
    return this.gateway.getGatewayCapabilityMatrix<T>(query);
  }

  getGatewayProviderCatalog<T>(): Promise<T> {
    return this.gateway.getGatewayProviderCatalog<T>();
  }

  getGatewayModelSelectionManifest<T>(query: Query): Promise<T> {
    return this.gateway.getGatewayModelSelectionManifest<T>(query);
  }

  listModelPrices<T>(): Promise<T> {
    return this.gateway.listModelPrices<T>();
  }

  matchModelPrice<T>(query: Query): Promise<T> {
    return this.gateway.matchModelPrice<T>(query);
  }

  listGatewayProviderKeys<T>(query: Query): Promise<T> {
    return this.gateway.listGatewayProviderKeys<T>(query);
  }

  getGatewayProviderKey<T>(keyId: string, query: Query): Promise<T> {
    return this.gateway.getGatewayProviderKey<T>(keyId, query);
  }

  createGatewayProviderKey<T>(body: Record<string, unknown>): Promise<T> {
    return this.gateway.createGatewayProviderKey<T>(body);
  }

  testGatewayProviderConnection<T>(body: Record<string, unknown>): Promise<T> {
    return this.gateway.testGatewayProviderConnection<T>(body);
  }

  updateGatewayProviderKey<T>(keyId: string, body: Record<string, unknown>): Promise<T> {
    return this.gateway.updateGatewayProviderKey<T>(keyId, body);
  }

  deleteGatewayProviderKey<T>(keyId: string): Promise<T> {
    return this.gateway.deleteGatewayProviderKey<T>(keyId);
  }

  upsertGatewayProviderKeyModelBinding<T>(
    keyId: string,
    body: Record<string, unknown>,
  ): Promise<T> {
    return this.gateway.upsertGatewayProviderKeyModelBinding<T>(keyId, body);
  }

  deleteGatewayProviderKeyModelBinding<T>(keyId: string, bindingId: string): Promise<T> {
    return this.gateway.deleteGatewayProviderKeyModelBinding<T>(keyId, bindingId);
  }

  updateGatewayProviderKeyEnabled<T>(keyId: string, body: Record<string, unknown>): Promise<T> {
    return this.gateway.updateGatewayProviderKeyEnabled<T>(keyId, body);
  }

  reorderGatewayProviderKeys<T>(body: Record<string, unknown>): Promise<T> {
    return this.gateway.reorderGatewayProviderKeys<T>(body);
  }

  getGatewaySettings<T>(): Promise<T> {
    return this.gateway.getGatewaySettings<T>();
  }

  updateGatewaySettings<T>(body: Record<string, unknown>): Promise<T> {
    return this.gateway.updateGatewaySettings<T>(body);
  }

  deleteGatewaySettings<T>(): Promise<T> {
    return this.gateway.deleteGatewaySettings<T>();
  }

  updateGatewayModelPolicies<T>(body: Record<string, unknown>): Promise<T> {
    return this.gateway.updateGatewayModelPolicies<T>(body);
  }

  updateGatewayAutoRouter<T>(body: Record<string, unknown>): Promise<T> {
    return this.gateway.updateGatewayAutoRouter<T>(body);
  }

  getGatewayGuardrails<T>(): Promise<T> {
    return this.gateway.getGatewayGuardrails<T>();
  }

  updateGatewayGuardrails<T>(body: Record<string, unknown>): Promise<T> {
    return this.gateway.updateGatewayGuardrails<T>(body);
  }

  dryRunGatewayGuardrails<T>(body: Record<string, unknown>): Promise<T> {
    return this.gateway.dryRunGatewayGuardrails<T>(body);
  }

  updateGatewayObservability<T>(body: Record<string, unknown>): Promise<T> {
    return this.gateway.updateGatewayObservability<T>(body);
  }

  pauseGateway<T>(): Promise<T> {
    return this.gateway.pauseGateway<T>();
  }

  resumeGateway<T>(): Promise<T> {
    return this.gateway.resumeGateway<T>();
  }

  // --- Telemetry / traces ---------------------------------------------------

  listTraces<T>(query: Query): Promise<T> {
    return this.telemetry.listTraces<T>(query);
  }

  listTraceStats<T>(query: Query): Promise<T> {
    return this.telemetry.listTraceStats<T>(query);
  }

  listConversations<T>(query: Query): Promise<T> {
    return this.telemetry.listConversations<T>(query);
  }

  listConversationTraces<T>(conversationId: string, query: Query): Promise<T> {
    return this.telemetry.listConversationTraces<T>(conversationId, query);
  }

  listObservedUsers<T>(query: Query): Promise<T> {
    return this.telemetry.listObservedUsers<T>(query);
  }

  getSpan<T>(traceId: string, spanId: string): Promise<T> {
    return this.telemetry.getSpan<T>(traceId, spanId);
  }

  listTraceSpans<T>(traceId: string, query?: Query): Promise<T> {
    return this.telemetry.listTraceSpans<T>(traceId, query);
  }

  getTraceOverview<T>(traceId: string, query: Query): Promise<T> {
    return this.telemetry.getTraceOverview<T>(traceId, query);
  }

  uploadOtlpTraces<T>(body: Record<string, unknown>): Promise<T> {
    return this.telemetry.uploadOtlpTraces<T>(body);
  }

  // --- Connectors -----------------------------------------------------------

  listProjectConnectors<T>(): Promise<T> {
    return this.connectors.listProjectConnectors<T>();
  }

  updateProjectConnector<T>(kind: string, body: Record<string, unknown>): Promise<T> {
    return this.connectors.updateProjectConnector<T>(kind, body);
  }

  setProjectConnectorEnabled<T>(kind: string, enabled: boolean): Promise<T> {
    return this.connectors.setProjectConnectorEnabled<T>(kind, enabled);
  }

  deleteProjectConnector<T>(kind: string): Promise<T> {
    return this.connectors.deleteProjectConnector<T>(kind);
  }
}
