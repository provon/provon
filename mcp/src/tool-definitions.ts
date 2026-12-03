import type { JsonSchemaType } from '@modelcontextprotocol/server';

export interface ProvonToolDefinition {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: JsonSchemaType;
}

export const SEARCH_TRACES_TOOL: ProvonToolDefinition = {
  name: 'search_traces',
  title: 'Search traces',
  description:
    'Search project traces by content or identity and return compact trace summaries. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        maxLength: 500,
        description: 'Search trace ids, span names, users, conversations, or message content.',
      },
      range: {
        type: 'string',
        description:
          'Relative window such as 1h, 24h, or 7d, or an absolute "<startMs>-<endMs>" window. Defaults to 7d.',
      },
      limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
      statuses: {
        type: 'array',
        items: { type: 'string', enum: ['ok', 'error', 'unknown'] },
        uniqueItems: true,
      },
    },
    additionalProperties: false,
  } as JsonSchemaType,
};

export const GET_TRACE_TOOL: ProvonToolDefinition = {
  name: 'get_trace',
  title: 'Get trace',
  description: 'Return one project trace with its bounded span outline. Read-only.',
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
    },
    required: ['trace_id'],
    additionalProperties: false,
  } as JsonSchemaType,
};

export const LIST_FINDINGS_TOOL: ProvonToolDefinition = {
  name: 'list_findings',
  title: 'List Findings',
  description: 'List and search current diagnostic Findings in this project. Read-only.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', maxLength: 500 },
      limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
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
    },
    additionalProperties: false,
  } as JsonSchemaType,
};

export const GET_FINDING_TOOL: ProvonToolDefinition = {
  name: 'get_finding',
  title: 'Get Finding',
  description: 'Return one diagnostic Finding with its evidence and occurrence history. Read-only.',
  inputSchema: {
    type: 'object',
    properties: { finding_id: { type: 'string', minLength: 1 } },
    required: ['finding_id'],
    additionalProperties: false,
  } as JsonSchemaType,
};

export const PROVON_TOOLS: readonly ProvonToolDefinition[] = [
  SEARCH_TRACES_TOOL,
  GET_TRACE_TOOL,
  LIST_FINDINGS_TOOL,
  GET_FINDING_TOOL,
];
