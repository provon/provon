import { McpServer, fromJsonSchema, type CallToolResult } from '@modelcontextprotocol/server';
import {
  ProvonApiError,
  type FindingFilters,
  type ProvonClient,
  type TraceFilterInput,
  type TraceSpanKeyInput,
  type TrajectoryStepContentRefRow,
} from './client.js';
import {
  CONVERSATION_FILTER_COLUMNS,
  TRACE_FILTER_COLUMNS,
  parseFilterConditions,
} from './filters.js';
import {
  projectConversationDetail,
  projectConversationSummary,
  projectConversationTrajectory,
  projectDiagnosticRule,
  projectFindingDetail,
  projectFindingStats,
  projectFindingSummary,
  projectGuardrailProfile,
  projectGuardrailStats,
  projectObservedUserSummary,
  projectProjectSummary,
  projectSpanContent,
  projectTraceDetail,
  projectTraceStats,
  projectTraceSummary,
  projectTrajectoryContent,
} from './projections.js';
import {
  GET_CONVERSATION_TOOL,
  GET_CONVERSATION_TRAJECTORY_TOOL,
  HANDOFF_FINDING_TOOL,
  REQUEST_RULE_BACKFILL_TOOL,
  RESOLVE_FINDING_TOOL,
  REVIEW_FINDING_TOOL,
  RUN_CONVERSATION_DIAGNOSIS_TOOL,
  SYNC_FINDING_WORK_ITEM_TOOL,
  GET_FINDING_COUNTS_TOOL,
  GET_FINDING_STATS_TOOL,
  GET_FINDING_TOOL,
  GET_GUARDRAILS_TOOL,
  GET_GUARDRAIL_STATS_TOOL,
  GET_OBSERVED_USER_TOOL,
  GET_PROJECT_TOOL,
  GET_SPAN_TOOL,
  GET_SPANS_TOOL,
  GET_TRAJECTORY_CONTENT_TOOL,
  GET_TRACE_STATS_TOOL,
  GET_TRACE_TOOL,
  LIST_CONVERSATIONS_TOOL,
  LIST_DIAGNOSTIC_RULES_TOOL,
  SEARCH_MEMORIES_TOOL,
  LIST_FINDINGS_TOOL,
  LIST_OBSERVED_USERS_TOOL,
  SEARCH_TRACES_TOOL,
  type ProvonToolDefinition,
} from './tool-definitions.js';

export const PROVON_MCP_SERVER_NAME = 'provon';
export const PROVON_MCP_SERVER_VERSION = '0.0.1';
export const PROVON_MCP_INSTRUCTIONS =
  'Read-only Provon investigation server. Start with get_project, then use search_traces, ' +
  'list_conversations, list_observed_users, or list_findings to locate activity. Inspect a trace ' +
  'with get_trace and get_span/get_spans, a conversation with get_conversation and ' +
  'get_conversation_trajectory/get_trajectory_content, and a diagnosed defect with get_finding. ' +
  'Use get_trace_stats, get_finding_stats, and get_guardrail_stats for trends. Pass nextCursor ' +
  'back as cursor to page through results.';

export interface CreateProvonMcpServerOptions {
  version?: string;
  /** Register the optional write tools. Defaults to false (read-only server). */
  writesEnabled?: boolean;
}

export function createProvonMcpServer(
  client: ProvonClient,
  options: CreateProvonMcpServerOptions = {},
): McpServer {
  const writesEnabled = options.writesEnabled === true;
  const server = new McpServer(
    {
      name: PROVON_MCP_SERVER_NAME,
      version: options.version ?? PROVON_MCP_SERVER_VERSION,
    },
    {
      instructions: writesEnabled
        ? `${PROVON_MCP_INSTRUCTIONS} Write tools are enabled: review/resolve Findings, hand off ` +
          'or sync repair work items, run conversation diagnosis, and request rule backfills.'
        : PROVON_MCP_INSTRUCTIONS,
    },
  );

  server.registerTool(
    SEARCH_TRACES_TOOL.name,
    toolConfig(SEARCH_TRACES_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const cursor = optionalString(input['cursor']);
        const range = optionalString(input['range']);
        const filters = parseFilterConditions(input['filters'], TRACE_FILTER_COLUMNS);
        if (typeof filters === 'string') return failureMessage(filters);
        const page = await client.searchTraces({
          ...traceFilters(input),
          ...(filters.conditions.length > 0 ? { filters: filters.conditions } : {}),
          limit: boundedInteger(input['limit'], 1, 50, 20),
          range: range ?? '7d',
          ...(cursor ? { cursor } : {}),
        });
        return success({
          traces: page.traces.map(projectTraceSummary),
          nextCursor: page.nextCursor,
        });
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
        const cursor = optionalString(input['cursor']);
        const overview = await client.getTrace(
          traceId,
          boundedInteger(input['span_limit'], 1, 500, 200),
          cursor,
        );
        const detail = overview ? projectTraceDetail(overview) : null;
        return detail ? success({ trace: detail }) : failureMessage(`Trace not found: ${traceId}`);
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    GET_SPAN_TOOL.name,
    toolConfig(GET_SPAN_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const traceId = requiredString(input['trace_id']);
        const spanId = requiredString(input['span_id']);
        if (!traceId) return failureMessage('trace_id is required.');
        if (!spanId) return failureMessage('span_id is required.');
        const startedAt = optionalNonNegativeInteger(input['started_at']);
        const span = await client.getSpan(traceId, spanId, startedAt);
        if (!span) return failureMessage(`Span not found: ${spanId}`);
        const content = projectSpanContent(
          span,
          boundedInteger(input['content_limit'], 1_000, 200_000, 20_000),
        );
        return success({
          span: content.span,
          truncated: content.truncated,
          contentLimit: content.contentLimit,
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    GET_TRACE_STATS_TOOL.name,
    toolConfig(GET_TRACE_STATS_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const filters = parseFilterConditions(input['filters'], TRACE_FILTER_COLUMNS);
        if (typeof filters === 'string') return failureMessage(filters);
        const stats = await client.getTraceStats({
          ...traceFilters(input),
          ...(filters.conditions.length > 0 ? { filters: filters.conditions } : {}),
          range: optionalString(input['range']) ?? '7d',
        });
        return success({ stats: projectTraceStats(stats) });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    LIST_CONVERSATIONS_TOOL.name,
    toolConfig(LIST_CONVERSATIONS_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const query = optionalString(input['query']);
        const userId = optionalString(input['user_id']);
        const cursor = optionalString(input['cursor']);
        const filters = parseFilterConditions(input['filters'], CONVERSATION_FILTER_COLUMNS);
        if (typeof filters === 'string') return failureMessage(filters);
        const page = await client.listConversations({
          limit: boundedInteger(input['limit'], 1, 50, 20),
          range: optionalString(input['range']) ?? '7d',
          ...(query ? { query } : {}),
          ...(userId ? { userId } : {}),
          ...(filters.conditions.length > 0 ? { filters: filters.conditions } : {}),
          ...(cursor ? { cursor } : {}),
        });
        return success({
          conversations: page.conversations.map(projectConversationSummary),
          nextCursor: page.nextCursor,
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    GET_CONVERSATION_TOOL.name,
    toolConfig(GET_CONVERSATION_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const conversationId = requiredString(input['conversation_id']);
        if (!conversationId) return failureMessage('conversation_id is required.');
        const cursor = optionalString(input['cursor']);
        const forest = await client.getConversation(
          conversationId,
          boundedInteger(input['trace_limit'], 1, 200, 50),
          cursor,
        );
        // An exhausted cursor is an empty page, not a missing conversation.
        if (forest.traceGroups.length === 0 && !cursor) {
          return failureMessage(`Conversation not found: ${conversationId}`);
        }
        return success({ conversation: projectConversationDetail(forest) });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    GET_CONVERSATION_TRAJECTORY_TOOL.name,
    toolConfig(GET_CONVERSATION_TRAJECTORY_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const conversationId = requiredString(input['conversation_id']);
        if (!conversationId) return failureMessage('conversation_id is required.');
        const cursor = optionalString(input['cursor']);
        const anchorTraceId = optionalString(input['anchor_trace_id']);
        if (cursor && anchorTraceId) {
          return failureMessage('cursor and anchor_trace_id are mutually exclusive.');
        }
        const anchorSpanId = optionalString(input['anchor_span_id']);
        const page = await client.getConversationTrajectory(conversationId, {
          limit: boundedInteger(input['limit'], 1, 50, 20),
          ...(cursor ? { cursor } : {}),
          ...(anchorTraceId ? { anchorTraceId } : {}),
          ...(anchorSpanId ? { anchorSpanId } : {}),
        });
        return success({ trajectory: projectConversationTrajectory(page) });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    GET_TRAJECTORY_CONTENT_TOOL.name,
    toolConfig(GET_TRAJECTORY_CONTENT_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const rawSteps = Array.isArray(input['steps']) ? input['steps'] : [];
        if (rawSteps.length === 0 || rawSteps.length > 64) {
          return failureMessage('steps must contain 1 to 64 entries.');
        }
        const refs: TrajectoryStepContentRefRow[] = [];
        for (const [index, raw] of rawSteps.entries()) {
          const step = asRecord(raw);
          const traceId = requiredString(step['trace_id']);
          const spanId = requiredString(step['span_id']);
          if (!traceId || !spanId) {
            return failureMessage(`steps[${index}] requires trace_id and span_id.`);
          }
          const previousTraceId = optionalString(step['previous_trace_id']);
          const previousSpanId = optionalString(step['previous_span_id']);
          if (Boolean(previousTraceId) !== Boolean(previousSpanId)) {
            return failureMessage(
              `steps[${index}] requires both previous_trace_id and previous_span_id, or neither.`,
            );
          }
          refs.push({
            currentSpan: { traceId, spanId },
            previousSpan:
              previousTraceId && previousSpanId
                ? { traceId: previousTraceId, spanId: previousSpanId }
                : null,
          });
        }
        const contents = await client.getTrajectoryContent(refs);
        return success({
          ...projectTrajectoryContent(
            refs,
            contents,
            boundedInteger(input['content_limit'], 1_000, 200_000, 20_000),
          ),
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    LIST_OBSERVED_USERS_TOOL.name,
    toolConfig(LIST_OBSERVED_USERS_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const query = optionalString(input['query']);
        const cursor = optionalString(input['cursor']);
        const page = await client.listObservedUsers({
          limit: boundedInteger(input['limit'], 1, 50, 20),
          range: optionalString(input['range']) ?? '7d',
          ...(query ? { query } : {}),
          ...(cursor ? { cursor } : {}),
        });
        return success({
          users: page.users.map(projectObservedUserSummary),
          nextCursor: page.nextCursor,
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    GET_OBSERVED_USER_TOOL.name,
    toolConfig(GET_OBSERVED_USER_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const userId = requiredString(input['user_id']);
        if (!userId) return failureMessage('user_id is required.');
        const user = await client.getObservedUser(userId);
        return user
          ? success({ user: projectObservedUserSummary(user) })
          : failureMessage(`Observed user not found: ${userId}`);
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    GET_SPANS_TOOL.name,
    toolConfig(GET_SPANS_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const rawSpans = Array.isArray(input['spans']) ? input['spans'] : [];
        if (rawSpans.length === 0 || rawSpans.length > 20) {
          return failureMessage('spans must contain 1 to 20 entries.');
        }
        const keys: TraceSpanKeyInput[] = [];
        for (const [index, raw] of rawSpans.entries()) {
          const span = asRecord(raw);
          const traceId = requiredString(span['trace_id']);
          const spanId = requiredString(span['span_id']);
          if (!traceId || !spanId) {
            return failureMessage(`spans[${index}] requires trace_id and span_id.`);
          }
          const startedAt = optionalNonNegativeInteger(span['started_at']);
          keys.push({
            traceId,
            spanId,
            ...(startedAt !== undefined ? { startedAt } : {}),
          });
        }
        const contentLimit = boundedInteger(input['content_limit'], 1_000, 200_000, 20_000);
        const results = await client.getSpans(keys);
        const spans = results.map((result) => {
          if (!result.span) {
            return {
              traceId: result.traceId,
              spanId: result.spanId,
              found: false,
              span: null,
              truncated: false,
            };
          }
          const content = projectSpanContent(result.span, contentLimit);
          return {
            traceId: result.traceId,
            spanId: result.spanId,
            found: true,
            span: content.span,
            truncated: content.truncated,
          };
        });
        return success({
          spans,
          truncated: spans.some((span) => span.truncated),
          contentLimit,
        });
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
        const cursor = optionalString(input['cursor']);
        const page = await client.listFindings({
          ...findingFilters(input),
          limit: boundedInteger(input['limit'], 1, 50, 20),
          ...(cursor ? { cursor } : {}),
        });
        return success({
          findings: page.findings.map(projectFindingSummary),
          nextCursor: page.nextCursor,
        });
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

  server.registerTool(
    GET_FINDING_COUNTS_TOOL.name,
    toolConfig(GET_FINDING_COUNTS_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const counts = await client.getFindingCounts(findingFilters(asRecord(args)));
        return success({ counts });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    GET_FINDING_STATS_TOOL.name,
    toolConfig(GET_FINDING_STATS_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const stats = await client.getFindingStats({
          ...findingFilters(input),
          range: optionalString(input['range']) ?? '7d',
        });
        return success({ stats: projectFindingStats(stats) });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    LIST_DIAGNOSTIC_RULES_TOOL.name,
    toolConfig(LIST_DIAGNOSTIC_RULES_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const includeDetails = optionalBoolean(input['include_details']) ?? false;
        const rules = await client.listDiagnosticRules();
        return success({
          rules: rules.map((rule) => projectDiagnosticRule(rule, includeDetails)),
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    SEARCH_MEMORIES_TOOL.name,
    toolConfig(SEARCH_MEMORIES_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const limitRaw = Number(input['limit']);
        const result = await client.searchMemories({
          ...(optionalString(input['query']) ? { query: optionalString(input['query']) } : {}),
          ...(optionalString(input['kind']) ? { kind: optionalString(input['kind']) } : {}),
          ...(Number.isInteger(limitRaw) && limitRaw > 0 ? { limit: Math.min(limitRaw, 50) } : {}),
        });
        return success({ memories: result.memories });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    GET_GUARDRAILS_TOOL.name,
    toolConfig(GET_GUARDRAILS_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const includeDetails = optionalBoolean(input['include_details']) ?? false;
        return success({
          guardrails: projectGuardrailProfile(await client.getGuardrails(), includeDetails),
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    GET_GUARDRAIL_STATS_TOOL.name,
    toolConfig(GET_GUARDRAIL_STATS_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const pluginIds = stringArray(input['plugin_ids']);
        if (pluginIds.length === 0 || pluginIds.length > 100) {
          return failureMessage('plugin_ids must contain 1 to 100 ids.');
        }
        const stats = await client.getGuardrailStats({
          range: optionalString(input['range']) ?? '7d',
          pluginIds,
        });
        return success({ stats: projectGuardrailStats(stats) });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    GET_PROJECT_TOOL.name,
    toolConfig(GET_PROJECT_TOOL),
    async (): Promise<CallToolResult> => {
      try {
        return success({ project: projectProjectSummary(await client.getProject()) });
      } catch (error) {
        return failure(error);
      }
    },
  );

  if (writesEnabled) {
    registerWriteTools(server, client);
  }

  return server;
}

const FINDING_DISMISSAL_REASONS = [
  'false_positive',
  'duplicate',
  'accepted_risk',
  'not_actionable',
  'other',
];
const FINDING_WORK_ITEM_PROVIDERS = ['github', 'gitlab', 'linear', 'jira'];

function registerWriteTools(server: McpServer, client: ProvonClient): void {
  server.registerTool(
    REVIEW_FINDING_TOOL.name,
    toolConfig(REVIEW_FINDING_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const findingId = requiredString(input['finding_id']);
        if (!findingId) return failureMessage('finding_id is required.');
        const reviewStatus = optionalString(input['review_status']);
        if (reviewStatus !== 'confirmed' && reviewStatus !== 'dismissed') {
          return failureMessage('review_status must be confirmed or dismissed.');
        }
        const dismissalReason = optionalString(input['dismissal_reason']);
        if (reviewStatus === 'dismissed') {
          if (!dismissalReason || !FINDING_DISMISSAL_REASONS.includes(dismissalReason)) {
            return failureMessage(
              `dismissal_reason must be one of: ${FINDING_DISMISSAL_REASONS.join(', ')}.`,
            );
          }
        }
        const finding = await client.updateFinding(findingId, {
          reviewStatus,
          ...(reviewStatus === 'dismissed' && dismissalReason ? { dismissalReason } : {}),
        });
        return success({ finding: projectFindingDetail(finding) });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    RESOLVE_FINDING_TOOL.name,
    toolConfig(RESOLVE_FINDING_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const findingId = requiredString(input['finding_id']);
        const resolutionStatus = optionalString(input['resolution_status']);
        if (!findingId) return failureMessage('finding_id is required.');
        if (resolutionStatus !== 'resolved' && resolutionStatus !== 'unresolved') {
          return failureMessage('resolution_status must be resolved or unresolved.');
        }
        const finding = await client.updateFinding(findingId, { resolutionStatus });
        return success({ finding: projectFindingDetail(finding) });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    HANDOFF_FINDING_TOOL.name,
    toolConfig(HANDOFF_FINDING_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const findingId = requiredString(input['finding_id']);
        const provider = optionalString(input['provider']);
        if (!findingId) return failureMessage('finding_id is required.');
        if (!provider || !FINDING_WORK_ITEM_PROVIDERS.includes(provider)) {
          return failureMessage(
            `provider must be one of: ${FINDING_WORK_ITEM_PROVIDERS.join(', ')}.`,
          );
        }
        const destination: Record<string, string> = {};
        for (const [key, value] of Object.entries(asRecord(input['destination']))) {
          if (typeof value !== 'string' || !value.trim()) {
            return failureMessage(`destination.${key} must be a non-empty string.`);
          }
          destination[key.trim()] = value.trim();
        }
        const finding = await client.createFindingHandoff(findingId, {
          provider,
          ...(Object.keys(destination).length > 0 ? { destination } : {}),
        });
        return success({ finding: projectFindingDetail(finding) });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    SYNC_FINDING_WORK_ITEM_TOOL.name,
    toolConfig(SYNC_FINDING_WORK_ITEM_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const findingId = requiredString(input['finding_id']);
        const workItemId = requiredString(input['work_item_id']);
        if (!findingId) return failureMessage('finding_id is required.');
        if (!workItemId) return failureMessage('work_item_id is required.');
        const result = await client.syncFindingWorkItem(findingId, workItemId);
        return success({
          outcome: result.outcome,
          finding: projectFindingDetail(result.finding),
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    RUN_CONVERSATION_DIAGNOSIS_TOOL.name,
    toolConfig(RUN_CONVERSATION_DIAGNOSIS_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const conversationId = requiredString(input['conversation_id']);
        const lastActivityAt = optionalNonNegativeInteger(input['last_activity_at']);
        if (!conversationId) return failureMessage('conversation_id is required.');
        if (lastActivityAt === undefined) {
          return failureMessage('last_activity_at must be a non-negative epoch-millisecond value.');
        }
        const traceIds = stringArray(input['trace_ids']);
        const result = await client.runConversationDiagnosis({
          conversationId,
          lastActivityAt,
          ...(traceIds.length > 0 ? { traceIds } : {}),
        });
        return success({ result });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    REQUEST_RULE_BACKFILL_TOOL.name,
    toolConfig(REQUEST_RULE_BACKFILL_TOOL),
    async (args): Promise<CallToolResult> => {
      try {
        const input = asRecord(args);
        const ruleId = requiredString(input['rule_id']);
        const startMs = optionalNonNegativeInteger(input['start_ms']);
        const endMs = optionalNonNegativeInteger(input['end_ms']);
        if (!ruleId) return failureMessage('rule_id is required.');
        if (startMs === undefined || endMs === undefined) {
          return failureMessage(
            'start_ms and end_ms must be non-negative epoch-millisecond values.',
          );
        }
        if (startMs >= endMs) return failureMessage('start_ms must be earlier than end_ms.');
        const maxConversations = optionalNonNegativeInteger(input['max_conversations']);
        if (maxConversations !== undefined && maxConversations < 1) {
          return failureMessage('max_conversations must be a positive integer.');
        }
        const result = await client.requestRuleBackfill(
          ruleId,
          {
            startMs,
            endMs,
            ...(maxConversations !== undefined ? { maxConversations } : {}),
          },
          optionalString(input['idempotency_key']),
        );
        return success({ result });
      } catch (error) {
        return failure(error);
      }
    },
  );
}

function toolConfig(tool: ProvonToolDefinition) {
  return {
    title: tool.title,
    description: tool.description,
    inputSchema: fromJsonSchema(tool.inputSchema),
    annotations: {
      readOnlyHint: tool.readOnly ?? true,
      openWorldHint: tool.openWorld ?? false,
      ...(tool.destructive === undefined ? {} : { destructiveHint: tool.destructive }),
      ...(tool.idempotent === undefined ? {} : { idempotentHint: tool.idempotent }),
    },
  };
}

function traceFilters(input: Record<string, unknown>): TraceFilterInput {
  const query = optionalString(input['query']);
  const issue = optionalTraceIssue(input['issue']);
  const statuses = stringArray(input['statuses']).filter(isTraceStatus);
  const environments = stringArray(input['environments']);
  const models = stringArray(input['models']);
  return {
    ...(query ? { query } : {}),
    ...(statuses.length > 0 ? { statuses } : {}),
    ...(issue ? { issue } : {}),
    ...(environments.length > 0 ? { environments } : {}),
    ...(models.length > 0 ? { models } : {}),
  };
}

function findingFilters(input: Record<string, unknown>): FindingFilters {
  const query = optionalString(input['query']);
  const severities = stringArray(input['severities']);
  const trackers = stringArray(input['trackers']);
  const reviewStatus = optionalString(input['review_status']);
  const resolutionStatus = optionalString(input['resolution_status']);
  const queue = optionalString(input['queue']);
  const stages = stringArray(input['stages']);
  const minScore = optionalUnitNumber(input['min_score']);
  const minConfidence = optionalUnitNumber(input['min_confidence']);
  const lastSeenAfter = optionalNonNegativeInteger(input['last_seen_after']);
  const lastSeenBefore = optionalNonNegativeInteger(input['last_seen_before']);
  return {
    ...(query ? { query } : {}),
    ...(severities.length > 0 ? { severities } : {}),
    ...(trackers.length > 0 ? { trackers } : {}),
    ...(reviewStatus ? { reviewStatus } : {}),
    ...(resolutionStatus ? { resolutionStatus } : {}),
    ...(queue ? { queue } : {}),
    ...(stages.length > 0 ? { stages } : {}),
    ...(minScore !== undefined ? { minScore } : {}),
    ...(minConfidence !== undefined ? { minConfidence } : {}),
    ...(lastSeenAfter !== undefined ? { lastSeenAfter } : {}),
    ...(lastSeenBefore !== undefined ? { lastSeenBefore } : {}),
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
  if (error instanceof ProvonApiError) {
    if (!error.status) return failureMessage(error.message || 'The Provon request failed.');
    if (error.status === 413) {
      return failureMessage(
        'Provon API HTTP 413: the response is too large. Retry with a smaller span_limit, ' +
          'trace_limit, or page size.',
      );
    }
    const message = error.message.replace(/[.\s]+$/, '');
    const code = error.code && error.code !== error.message ? ` ${error.code}` : '';
    const hint =
      error.status === 401
        ? ' Check PROVON_API_KEY.'
        : error.status === 403
          ? ' The API key may lack a required capability.'
          : error.status === 404
            ? ' The resource may not exist or may be outside the retention window.'
            : '';
    return failureMessage(`Provon API HTTP ${error.status}${code}: ${message}.${hint}`);
  }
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

function optionalBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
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

function optionalUnitNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(1, value))
    : undefined;
}

function optionalNonNegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function optionalTraceIssue(value: unknown): 'errors' | 'guardrails' | undefined {
  return value === 'errors' || value === 'guardrails' ? value : undefined;
}

function isTraceStatus(value: string): value is 'ok' | 'error' | 'unknown' {
  return value === 'ok' || value === 'error' || value === 'unknown';
}
