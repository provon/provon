import type { JsonSchemaType } from '@modelcontextprotocol/server';
import { conversationFilterColumnsDescription, traceFilterColumnsDescription } from './filters.js';

export interface ProvonToolDefinition {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: JsonSchemaType;
  /** Defaults to true; write tools set this to false. */
  readonly readOnly?: boolean;
  /** Defaults to false; handoff tools call an external issue tracker. */
  readonly openWorld?: boolean;
  readonly destructive?: boolean;
  readonly idempotent?: boolean;
}

const filterValueSchema = {
  anyOf: [
    { type: 'string' },
    { type: 'number' },
    { type: 'array', items: { type: 'string' }, minItems: 1 },
    { type: 'null' },
  ],
};

function filtersProperty(columns: string, description: string): Record<string, unknown> {
  return {
    type: 'array',
    maxItems: 20,
    description: `${description} Supported columns: ${columns}. Conditions are combined with AND.`,
    items: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: ['datetime', 'string', 'stringOptions', 'arrayOptions', 'number', 'null'],
        },
        column: { type: 'string', minLength: 1 },
        operator: {
          type: 'string',
          enum: [
            '=',
            '>',
            '<',
            '>=',
            '<=',
            'contains',
            'does not contain',
            'starts with',
            'ends with',
            'any of',
            'none of',
            'all of',
            'is null',
            'is not null',
          ],
        },
        value: filterValueSchema,
      },
      required: ['type', 'column', 'operator', 'value'],
      additionalProperties: false,
    },
  };
}

const traceFilterProperties: Record<string, unknown> = {
  query: {
    type: 'string',
    maxLength: 500,
    description: 'Search trace ids, span names, users, conversations, or message content.',
  },
  statuses: {
    type: 'array',
    description: "Match traces by status; 'error' selects traces with failed spans.",
    items: { type: 'string', enum: ['ok', 'error', 'unknown'] },
    uniqueItems: true,
  },
  issue: {
    type: 'string',
    enum: ['errors', 'guardrails'],
    description: 'Restrict to traces with error spans or guardrail hits.',
  },
  environments: {
    type: 'array',
    description: 'Restrict to any of these environments.',
    items: { type: 'string' },
    uniqueItems: true,
  },
  models: {
    type: 'array',
    description: 'Restrict to traces that used any of these models.',
    items: { type: 'string' },
    uniqueItems: true,
  },
  filters: filtersProperty(
    traceFilterColumnsDescription(),
    'Structured trace filters such as guardrail_rules, provider, agent, workflow, ' +
      'userId, conversationId, numeric thresholds, and started_at.',
  ),
};

const findingFilterProperties: Record<string, unknown> = {
  query: {
    type: 'string',
    maxLength: 200,
    description: 'Search Finding titles, summaries, root causes, and suggested fixes.',
  },
  severities: {
    type: 'array',
    items: { type: 'string', enum: ['critical', 'high', 'medium', 'low', 'info'] },
    uniqueItems: true,
  },
  trackers: {
    type: 'array',
    description: 'Issue tracker that owns the repair; "none" selects Findings not handed off.',
    items: { type: 'string', enum: ['github', 'gitlab', 'linear', 'jira', 'none'] },
    uniqueItems: true,
  },
  review_status: { type: 'string', enum: ['unreviewed', 'confirmed', 'dismissed'] },
  resolution_status: {
    type: 'string',
    enum: ['unresolved', 'awaiting_verification', 'resolved', 'regressed'],
  },
  queue: {
    type: 'string',
    enum: ['active', 'resolved', 'ignored'],
    description: 'Workbench review queue the Finding currently belongs to.',
  },
  stages: {
    type: 'array',
    description: 'Agent-loop stage where the defect surfaced.',
    items: {
      type: 'string',
      enum: ['understanding', 'planning', 'execution', 'verification', 'final-answer', 'runtime'],
    },
    uniqueItems: true,
  },
  min_score: { type: 'number', minimum: 0, maximum: 1 },
  min_confidence: { type: 'number', minimum: 0, maximum: 1 },
  last_seen_after: {
    type: 'integer',
    minimum: 0,
    description: 'Epoch milliseconds; only Findings last seen at or after this time.',
  },
  last_seen_before: {
    type: 'integer',
    minimum: 0,
    description: 'Epoch milliseconds; only Findings last seen before this time.',
  },
};

const previewNote = 'List previews are capped; use get_span for full span input and output.';

export const SEARCH_TRACES_TOOL: ProvonToolDefinition = {
  name: 'search_traces',
  title: 'Search traces',
  description:
    `Search project traces by content or identity and return compact trace summaries. ${previewNote} ` +
    'Pass the returned nextCursor to continue when present. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      ...traceFilterProperties,
      range: {
        type: 'string',
        description:
          'Relative window such as 1h, 24h, or 7d, or an absolute "<startMs>-<endMs>" window.',
        default: '7d',
      },
      limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
      cursor: {
        type: 'string',
        minLength: 1,
        description: 'Opaque pagination cursor from a previous search_traces result.',
      },
    },
    additionalProperties: false,
  } as JsonSchemaType,
};

export const GET_TRACE_TOOL: ProvonToolDefinition = {
  name: 'get_trace',
  title: 'Get trace',
  description:
    'Return one project trace with its bounded span outline. When truncated is true, pass the ' +
    'returned nextCursor as cursor to read more spans. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      trace_id: { type: 'string', minLength: 1 },
      span_limit: {
        type: 'integer',
        minimum: 1,
        maximum: 500,
        default: 200,
        description: 'Maximum number of spans to return.',
      },
      cursor: {
        type: 'string',
        minLength: 1,
        description: 'Opaque span cursor from a previous get_trace result.',
      },
    },
    required: ['trace_id'],
    additionalProperties: false,
  } as JsonSchemaType,
};

export const GET_SPAN_TOOL: ProvonToolDefinition = {
  name: 'get_span',
  title: 'Get span',
  description:
    'Return the full stored payload of one span, including model messages, tool arguments, and ' +
    'tool results. Strings longer than content_limit are truncated. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      trace_id: { type: 'string', minLength: 1 },
      span_id: { type: 'string', minLength: 1 },
      started_at: {
        type: 'integer',
        minimum: 0,
        description:
          'Optional epoch-millisecond start time; use the startMs value from a span outline to narrow the storage lookup.',
      },
      content_limit: {
        type: 'integer',
        minimum: 1000,
        maximum: 200000,
        default: 20000,
        description: 'Maximum characters kept per string value in the returned span.',
      },
    },
    required: ['trace_id', 'span_id'],
    additionalProperties: false,
  } as JsonSchemaType,
};

export const GET_TRACE_STATS_TOOL: ProvonToolDefinition = {
  name: 'get_trace_stats',
  title: 'Get trace stats',
  description:
    'Return bucketed trace and error counts plus error/guardrail totals for a time window. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      ...traceFilterProperties,
      range: {
        type: 'string',
        description:
          'Relative window such as 1h, 24h, or 7d, or an absolute "<startMs>-<endMs>" window. Defaults to 7d.',
        default: '7d',
      },
    },
    additionalProperties: false,
  } as JsonSchemaType,
};

export const LIST_CONVERSATIONS_TOOL: ProvonToolDefinition = {
  name: 'list_conversations',
  title: 'List conversations',
  description:
    'List and search project conversations with their trace, span, error, token, and cost rollups. ' +
    'Pass the returned nextCursor to continue when present. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        maxLength: 500,
        description: 'Search conversation ids or message content.',
      },
      user_id: { type: 'string', minLength: 1 },
      filters: filtersProperty(
        conversationFilterColumnsDescription(),
        'Structured conversation filters such as model, userId, numeric thresholds, and started_at.',
      ),
      range: {
        type: 'string',
        description:
          'Relative window such as 1h, 24h, or 7d, or an absolute "<startMs>-<endMs>" window. Defaults to 7d.',
        default: '7d',
      },
      limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
      cursor: {
        type: 'string',
        minLength: 1,
        description: 'Opaque pagination cursor from a previous list_conversations result.',
      },
    },
    additionalProperties: false,
  } as JsonSchemaType,
};

export const GET_CONVERSATION_TOOL: ProvonToolDefinition = {
  name: 'get_conversation',
  title: 'Get conversation',
  description:
    'Return the span forest of one conversation across its most recent turns, grouped by trace. ' +
    'Pass the returned nextCursor as cursor to read older turns; spansTruncated means the ' +
    'span budget cut this window short. Use get_span to read the full input and output of any span. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      conversation_id: { type: 'string', minLength: 1 },
      trace_limit: {
        type: 'integer',
        minimum: 1,
        maximum: 200,
        default: 50,
        description: 'Maximum number of traces (turns) to hydrate per page.',
      },
      cursor: {
        type: 'string',
        minLength: 1,
        description: 'Opaque pagination cursor from a previous get_conversation result.',
      },
    },
    required: ['conversation_id'],
    additionalProperties: false,
  } as JsonSchemaType,
};

export const GET_CONVERSATION_TRAJECTORY_TOOL: ProvonToolDefinition = {
  name: 'get_conversation_trajectory',
  title: 'Get conversation trajectory',
  description:
    'Return the turn-by-turn trajectory of one conversation: foreground model calls, tool ' +
    'operations, and bounded message previews. Pass nextCursor or prevCursor as cursor to page; ' +
    'cursor and anchor_trace_id are mutually exclusive. Use get_trajectory_content for full ' +
    'messages. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      conversation_id: { type: 'string', minLength: 1 },
      limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
      cursor: { type: 'string', minLength: 1 },
      anchor_trace_id: {
        type: 'string',
        minLength: 1,
        description: 'Center the page on this trace. Mutually exclusive with cursor.',
      },
      anchor_span_id: {
        type: 'string',
        minLength: 1,
        description: 'Resolve the anchor to the model call that owns this span.',
      },
    },
    required: ['conversation_id'],
    additionalProperties: false,
  } as JsonSchemaType,
};

export const GET_TRAJECTORY_CONTENT_TOOL: ProvonToolDefinition = {
  name: 'get_trajectory_content',
  title: 'Get trajectory step content',
  description:
    'Resolve full input and output messages for up to 64 trajectory steps in one batch. ' +
    'Take content_ref from get_conversation_trajectory. Strings longer than content_limit are ' +
    'truncated. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      steps: {
        type: 'array',
        minItems: 1,
        maxItems: 64,
        description: 'Steps to hydrate, addressed by their content_ref.',
        items: {
          type: 'object',
          properties: {
            trace_id: { type: 'string', minLength: 1 },
            span_id: { type: 'string', minLength: 1 },
            previous_trace_id: { type: 'string', minLength: 1 },
            previous_span_id: { type: 'string', minLength: 1 },
          },
          required: ['trace_id', 'span_id'],
          additionalProperties: false,
        },
      },
      content_limit: {
        type: 'integer',
        minimum: 1000,
        maximum: 200000,
        default: 20000,
        description: 'Maximum characters kept per string value.',
      },
    },
    required: ['steps'],
    additionalProperties: false,
  } as JsonSchemaType,
};

export const LIST_OBSERVED_USERS_TOOL: ProvonToolDefinition = {
  name: 'list_observed_users',
  title: 'List observed users',
  description:
    'List and search application users observed in this project, with trace, conversation, span, ' +
    'error, token, and cost rollups. Pass the returned nextCursor to continue. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        maxLength: 200,
        description: 'Search observed user ids.',
      },
      range: {
        type: 'string',
        description:
          'Relative window such as 1h, 24h, or 7d, or an absolute "<startMs>-<endMs>" window.',
        default: '7d',
      },
      limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
      cursor: {
        type: 'string',
        minLength: 1,
        description: 'Opaque pagination cursor from a previous list_observed_users result.',
      },
    },
    additionalProperties: false,
  } as JsonSchemaType,
};

export const GET_OBSERVED_USER_TOOL: ProvonToolDefinition = {
  name: 'get_observed_user',
  title: 'Get observed user',
  description:
    'Return one application user observed in this project with their activity, error, token, and ' +
    'cost rollups. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      user_id: { type: 'string', minLength: 1 },
    },
    required: ['user_id'],
    additionalProperties: false,
  } as JsonSchemaType,
};

export const GET_FINDING_STATS_TOOL: ProvonToolDefinition = {
  name: 'get_finding_stats',
  title: 'Get Finding stats',
  description:
    'Return bucketed Finding volume (total and high-severity) for a time window, using the same ' +
    'filters as list_findings. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      ...findingFilterProperties,
      range: {
        type: 'string',
        description:
          'Relative window such as 1h, 24h, or 7d, or an absolute "<startMs>-<endMs>" window.',
        default: '7d',
      },
    },
    additionalProperties: false,
  } as JsonSchemaType,
};

export const GET_GUARDRAIL_STATS_TOOL: ProvonToolDefinition = {
  name: 'get_guardrail_stats',
  title: 'Get guardrail stats',
  description:
    'Return per-guardrail hit and affected-trace counts for a time window. Take plugin ids from ' +
    'get_guardrails or from trace guardrailHits. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      plugin_ids: {
        type: 'array',
        minItems: 1,
        maxItems: 100,
        description: 'Guardrail plugin ids, for example provon.guard.pii.',
        items: { type: 'string', minLength: 1 },
        uniqueItems: true,
      },
      range: {
        type: 'string',
        description:
          'Relative window such as 1h, 24h, or 7d, or an absolute "<startMs>-<endMs>" window.',
        default: '7d',
      },
    },
    required: ['plugin_ids'],
    additionalProperties: false,
  } as JsonSchemaType,
};

export const GET_PROJECT_TOOL: ProvonToolDefinition = {
  name: 'get_project',
  title: 'Get project',
  description: 'Return the project this MCP server is scoped to. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {},
    additionalProperties: false,
  } as JsonSchemaType,
};

export const GET_SPANS_TOOL: ProvonToolDefinition = {
  name: 'get_spans',
  title: 'Get spans',
  description:
    'Return the full stored payloads of up to 20 spans in one call. Strings longer than ' +
    'content_limit are truncated; missing spans are reported per entry. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      spans: {
        type: 'array',
        minItems: 1,
        maxItems: 20,
        items: {
          type: 'object',
          properties: {
            trace_id: { type: 'string', minLength: 1 },
            span_id: { type: 'string', minLength: 1 },
            started_at: {
              type: 'integer',
              minimum: 0,
              description:
                'Optional epoch-millisecond start time; use the startMs value from a span outline.',
            },
          },
          required: ['trace_id', 'span_id'],
          additionalProperties: false,
        },
      },
      content_limit: {
        type: 'integer',
        minimum: 1000,
        maximum: 200000,
        default: 20000,
        description: 'Maximum characters kept per string value in each span.',
      },
    },
    required: ['spans'],
    additionalProperties: false,
  } as JsonSchemaType,
};

export const LIST_FINDINGS_TOOL: ProvonToolDefinition = {
  name: 'list_findings',
  title: 'List Findings',
  description:
    'List and search current diagnostic Findings in this project, including stage and repair ' +
    'handoff/work-item state. Pass the returned nextCursor to continue when present. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      ...findingFilterProperties,
      limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
      cursor: {
        type: 'string',
        minLength: 1,
        description: 'Opaque pagination cursor from a previous list_findings result.',
      },
    },
    additionalProperties: false,
  } as JsonSchemaType,
};

export const GET_FINDING_TOOL: ProvonToolDefinition = {
  name: 'get_finding',
  title: 'Get Finding',
  description:
    'Return one diagnostic Finding with its evidence, conversation occurrence history, review ' +
    'history, causal relations, and repair handoff/work-item state. Read-only.',
  inputSchema: {
    type: 'object',
    properties: { finding_id: { type: 'string', minLength: 1 } },
    required: ['finding_id'],
    additionalProperties: false,
  } as JsonSchemaType,
};

export const GET_FINDING_COUNTS_TOOL: ProvonToolDefinition = {
  name: 'get_finding_counts',
  title: 'Get Finding counts',
  description:
    'Return Finding facet counts by queue, severity, stage, and tracker for the same filters as ' +
    'list_findings. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      ...findingFilterProperties,
    },
    additionalProperties: false,
  } as JsonSchemaType,
};

export const LIST_DIAGNOSTIC_RULES_TOOL: ProvonToolDefinition = {
  name: 'list_diagnostic_rules',
  title: 'List diagnostic rules',
  description:
    'List the project diagnostic rule catalog with enabled state and covered category keys. ' +
    'Set include_details to return thresholds, keywords, and review configuration. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      include_details: {
        type: 'boolean',
        default: false,
        description: 'Include each rule configuration. Defaults to false.',
      },
    },
    additionalProperties: false,
  } as JsonSchemaType,
};

export const SEARCH_MEMORIES_TOOL: ProvonToolDefinition = {
  name: 'search_memories',
  title: 'Search project memories',
  description:
    'Search durable project memories extracted from settled conversations: user preferences, ' +
    'project conventions, architecture decisions, environment facts, and reusable workflows. ' +
    'Use this before answering to reuse remembered context. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        maxLength: 200,
        description: 'Keyword search over memory title, content, and topics.',
      },
      kind: {
        type: 'string',
        enum: [
          'user_preference',
          'project_convention',
          'architecture_decision',
          'environment_fact',
          'workflow',
        ],
        description: 'Restrict to one memory category.',
      },
      limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
    },
    additionalProperties: false,
  } as JsonSchemaType,
};

export const GET_GUARDRAILS_TOOL: ProvonToolDefinition = {
  name: 'get_guardrails',
  title: 'Get guardrails',
  description:
    'Return the project guardrail mode and configured rules with their enabled state and action. ' +
    'Set include_details to return rule parameters. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      include_details: {
        type: 'boolean',
        default: false,
        description: 'Include each rule parameter object. Defaults to false.',
      },
    },
    additionalProperties: false,
  } as JsonSchemaType,
};

export const REVIEW_FINDING_TOOL: ProvonToolDefinition = {
  name: 'review_finding',
  title: 'Review Finding',
  description:
    'Confirm or dismiss one Finding. Dismissing requires a dismissal_reason. Requires a key with ' +
    'diagnostics:write; only registered when PROVON_MCP_ENABLE_WRITES is enabled.',
  readOnly: false,
  destructive: true,
  inputSchema: {
    type: 'object',
    properties: {
      finding_id: { type: 'string', minLength: 1 },
      review_status: { type: 'string', enum: ['confirmed', 'dismissed'] },
      dismissal_reason: {
        type: 'string',
        enum: ['false_positive', 'duplicate', 'accepted_risk', 'not_actionable', 'other'],
        description: 'Required when review_status is dismissed.',
      },
    },
    required: ['finding_id', 'review_status'],
    additionalProperties: false,
  } as JsonSchemaType,
};

export const RESOLVE_FINDING_TOOL: ProvonToolDefinition = {
  name: 'resolve_finding',
  title: 'Resolve Finding',
  description:
    'Mark one Finding resolved or unresolved. Requires a key with diagnostics:write; only ' +
    'registered when PROVON_MCP_ENABLE_WRITES is enabled.',
  readOnly: false,
  destructive: true,
  inputSchema: {
    type: 'object',
    properties: {
      finding_id: { type: 'string', minLength: 1 },
      resolution_status: { type: 'string', enum: ['resolved', 'unresolved'] },
    },
    required: ['finding_id', 'resolution_status'],
    additionalProperties: false,
  } as JsonSchemaType,
};

export const HANDOFF_FINDING_TOOL: ProvonToolDefinition = {
  name: 'handoff_finding',
  title: 'Hand off Finding',
  description:
    'Create an issue-tracker work item for one Finding. Requires a configured connector and a ' +
    'key with diagnostics:write; only registered when PROVON_MCP_ENABLE_WRITES is enabled.',
  readOnly: false,
  destructive: false,
  openWorld: true,
  inputSchema: {
    type: 'object',
    properties: {
      finding_id: { type: 'string', minLength: 1 },
      provider: { type: 'string', enum: ['github', 'gitlab', 'linear', 'jira'] },
      destination: {
        type: 'object',
        description: 'Tracker destination fields, for example {"owner":"acme","repo":"app"}.',
        additionalProperties: { type: 'string' },
      },
    },
    required: ['finding_id', 'provider'],
    additionalProperties: false,
  } as JsonSchemaType,
};

export const SYNC_FINDING_WORK_ITEM_TOOL: ProvonToolDefinition = {
  name: 'sync_finding_work_item',
  title: 'Sync Finding work item',
  description:
    'Refresh the external work item state for one Finding. Requires a key with diagnostics:write; ' +
    'only registered when PROVON_MCP_ENABLE_WRITES is enabled.',
  readOnly: false,
  destructive: false,
  openWorld: true,
  idempotent: true,
  inputSchema: {
    type: 'object',
    properties: {
      finding_id: { type: 'string', minLength: 1 },
      work_item_id: { type: 'string', minLength: 1 },
    },
    required: ['finding_id', 'work_item_id'],
    additionalProperties: false,
  } as JsonSchemaType,
};

export const RUN_CONVERSATION_DIAGNOSIS_TOOL: ProvonToolDefinition = {
  name: 'run_conversation_diagnosis',
  title: 'Run conversation diagnosis',
  description:
    'Enqueue an on-demand diagnosis run for one conversation. Requires a key with ' +
    'diagnostics:write; only registered when PROVON_MCP_ENABLE_WRITES is enabled.',
  readOnly: false,
  destructive: false,
  inputSchema: {
    type: 'object',
    properties: {
      conversation_id: { type: 'string', minLength: 1 },
      last_activity_at: {
        type: 'integer',
        minimum: 0,
        description: 'Epoch milliseconds of the conversation activity to diagnose.',
      },
      trace_ids: {
        type: 'array',
        description: 'Optional explicit trace ids for the run.',
        items: { type: 'string', minLength: 1 },
        uniqueItems: true,
      },
    },
    required: ['conversation_id', 'last_activity_at'],
    additionalProperties: false,
  } as JsonSchemaType,
};

export const REQUEST_RULE_BACKFILL_TOOL: ProvonToolDefinition = {
  name: 'request_rule_backfill',
  title: 'Request rule backfill',
  description:
    'Enqueue a historical backfill for one diagnostic rule. Requires a key with ' +
    'diagnostics:write; only registered when PROVON_MCP_ENABLE_WRITES is enabled.',
  readOnly: false,
  destructive: false,
  idempotent: true,
  inputSchema: {
    type: 'object',
    properties: {
      rule_id: { type: 'string', minLength: 1 },
      start_ms: { type: 'integer', minimum: 0 },
      end_ms: { type: 'integer', minimum: 0 },
      max_conversations: { type: 'integer', minimum: 1, maximum: 100_000 },
      idempotency_key: {
        type: 'string',
        minLength: 1,
        description: 'Optional idempotency key sent with the backfill request.',
      },
    },
    required: ['rule_id', 'start_ms', 'end_ms'],
    additionalProperties: false,
  } as JsonSchemaType,
};

export const PROVON_WRITE_TOOLS: readonly ProvonToolDefinition[] = [
  REVIEW_FINDING_TOOL,
  RESOLVE_FINDING_TOOL,
  HANDOFF_FINDING_TOOL,
  SYNC_FINDING_WORK_ITEM_TOOL,
  RUN_CONVERSATION_DIAGNOSIS_TOOL,
  REQUEST_RULE_BACKFILL_TOOL,
];

export const PROVON_TOOLS: readonly ProvonToolDefinition[] = [
  SEARCH_TRACES_TOOL,
  GET_TRACE_TOOL,
  GET_SPAN_TOOL,
  GET_TRACE_STATS_TOOL,
  LIST_CONVERSATIONS_TOOL,
  GET_CONVERSATION_TOOL,
  GET_CONVERSATION_TRAJECTORY_TOOL,
  GET_TRAJECTORY_CONTENT_TOOL,
  LIST_OBSERVED_USERS_TOOL,
  GET_OBSERVED_USER_TOOL,
  GET_SPANS_TOOL,
  LIST_FINDINGS_TOOL,
  GET_FINDING_TOOL,
  GET_FINDING_COUNTS_TOOL,
  GET_FINDING_STATS_TOOL,
  LIST_DIAGNOSTIC_RULES_TOOL,
  SEARCH_MEMORIES_TOOL,
  GET_GUARDRAILS_TOOL,
  GET_GUARDRAIL_STATS_TOOL,
  GET_PROJECT_TOOL,
];
