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

export const LIST_CHECK_RULES_TOOL: ProvonToolDefinition = {
  name: 'list_check_rules',
  title: 'List check rules',
  description:
    'List the project check rules with enabled state. Set include_details to return each rule ' +
    'configuration. Read-only.',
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

export const GET_CHECK_CONTEXT_TOOL: ProvonToolDefinition = {
  name: 'get_check_context',
  title: 'Get check context',
  description:
    "Return the project's enabled check rules rendered as session context and as a Markdown " +
    'skill document. Apply the rules that fit your current task. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {},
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
  LIST_CHECK_RULES_TOOL,
  GET_CHECK_CONTEXT_TOOL,
  GET_GUARDRAILS_TOOL,
  GET_GUARDRAIL_STATS_TOOL,
  GET_PROJECT_TOOL,
];
