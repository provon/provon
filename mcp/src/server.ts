import { McpServer, fromJsonSchema, type CallToolResult } from '@modelcontextprotocol/server';
import type { ProvonClient } from './client.js';
import {
  projectFindingDetail,
  projectFindingSummary,
  projectTraceDetail,
  projectTraceSummary,
} from './projections.js';
import {
  GET_FINDING_TOOL,
  GET_TRACE_TOOL,
  LIST_FINDINGS_TOOL,
  SEARCH_TRACES_TOOL,
  type ProvonToolDefinition,
} from './tool-definitions.js';

export const PROVON_MCP_SERVER_NAME = 'provon';
export const PROVON_MCP_SERVER_VERSION = '0.1.0';

export interface CreateProvonMcpServerOptions {
  version?: string;
}

export function createProvonMcpServer(
  client: ProvonClient,
  options: CreateProvonMcpServerOptions = {},
): McpServer {
  const server = new McpServer({
    name: PROVON_MCP_SERVER_NAME,
    version: options.version ?? PROVON_MCP_SERVER_VERSION,
  });

  server.registerTool(
    SEARCH_TRACES_TOOL.name,
    toolConfig(SEARCH_TRACES_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const query = optionalString(input['query']);
        const range = optionalString(input['range']);
        const statuses = stringArray(input['statuses']).filter(isTraceStatus);
        const traces = await client.searchTraces({
          limit: boundedInteger(input['limit'], 1, 50, 20),
          range: range ?? '7d',
          ...(query ? { query } : {}),
          ...(statuses.length > 0 ? { statuses } : {}),
        });
        return success({ traces: traces.map(projectTraceSummary) });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    GET_TRACE_TOOL.name,
    toolConfig(GET_TRACE_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const traceId = requiredString(input['trace_id']);
        if (!traceId) return failureMessage('trace_id is required.');
        const overview = await client.getTrace(
          traceId,
          boundedInteger(input['span_limit'], 1, 500, 200),
        );
        const detail = overview ? projectTraceDetail(overview) : null;
        return detail ? success({ trace: detail }) : failureMessage(`Trace not found: ${traceId}`);
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    LIST_FINDINGS_TOOL.name,
    toolConfig(LIST_FINDINGS_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const query = optionalString(input['query']);
        const severities = stringArray(input['severities']);
        const trackers = stringArray(input['trackers']);
        const reviewStatus = optionalString(input['review_status']);
        const resolutionStatus = optionalString(input['resolution_status']);
        const findings = await client.listFindings({
          limit: boundedInteger(input['limit'], 1, 50, 20),
          ...(query ? { query } : {}),
          ...(severities.length > 0 ? { severities } : {}),
          ...(trackers.length > 0 ? { trackers } : {}),
          ...(reviewStatus ? { reviewStatus } : {}),
          ...(resolutionStatus ? { resolutionStatus } : {}),
        });
        return success({ findings: findings.map(projectFindingSummary) });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    GET_FINDING_TOOL.name,
    toolConfig(GET_FINDING_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const findingId = requiredString(input['finding_id']);
        if (!findingId) return failureMessage('finding_id is required.');
        const finding = await client.getFinding(findingId);
        return finding
          ? success({ finding: projectFindingDetail(finding) })
          : failureMessage(`Finding not found: ${findingId}`);
      } catch (error) {
        return failure(error);
      }
    },
  );

  return server;
}

function toolConfig(tool: ProvonToolDefinition) {
  return {
    title: tool.title,
    description: tool.description,
    inputSchema: fromJsonSchema(tool.inputSchema),
  };
}

function success(value: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(value) }],
    structuredContent: value,
    isError: false,
  };
}

function failure(error: unknown): CallToolResult {
  const message =
    error instanceof Error && error.message ? error.message : 'The Provon request failed.';
  return failureMessage(message);
}

function failureMessage(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function requiredString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function optionalString(value: unknown): string | undefined {
  return requiredString(value) || undefined;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? [...new Set(value.filter((entry): entry is string => typeof entry === 'string'))]
    : [];
}

function boundedInteger(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value)
    ? Math.max(min, Math.min(max, value))
    : fallback;
}

function isTraceStatus(value: string): value is 'ok' | 'error' | 'unknown' {
  return value === 'ok' || value === 'error' || value === 'unknown';
}
