import { toJsonValue, type JsonValue } from './json.js';
import {
  GenAICostSchema,
  type GenAICost,
  type GenAIEventSemantics,
  type GenAIMetricSemantics,
  type GenAISpanSemantics,
  type GenAISpanType,
  type OTelUser,
} from './otel-schemas.js';

export interface AttributeSemanticsOptions {
  /**
   * Attributes have already been accepted as bounded JsonValue instances.
   * Object/array values can be reused directly; JSON-looking strings are still
   * parsed and validated because OTLP exporters commonly encode tool args as strings.
   */
  trustedJsonValues?: boolean;
}

const DEFAULT_GEN_AI_COST = GenAICostSchema.parse({});

export function userSemanticsFromAttributes(
  attributes: Record<string, unknown>,
  options?: AttributeSemanticsOptions,
): OTelUser | null {
  if (
    !Object.prototype.hasOwnProperty.call(attributes, 'user.id') &&
    !Object.prototype.hasOwnProperty.call(attributes, 'user.email') &&
    !Object.prototype.hasOwnProperty.call(attributes, 'user.full_name') &&
    !Object.prototype.hasOwnProperty.call(attributes, 'user.hash') &&
    !Object.prototype.hasOwnProperty.call(attributes, 'user.name') &&
    !Object.prototype.hasOwnProperty.call(attributes, 'user.roles')
  ) {
    return null;
  }

  return {
    id: stringAttr(attributes, 'user.id'),
    email: stringAttr(attributes, 'user.email'),
    full_name: stringAttr(attributes, 'user.full_name'),
    hash: stringAttr(attributes, 'user.hash'),
    name: stringAttr(attributes, 'user.name'),
    roles: stringArrayValue(attributes['user.roles'], options),
  };
}

export function genAISemanticsFromAttributes(
  attributes: Record<string, unknown>,
  options?: AttributeSemanticsOptions,
): GenAISpanSemantics | null {
  let hasGenAIAttribute = false;
  let operationName: string | null = null;
  let providerName: string | null = null;
  let errorType: string | null = null;
  let conversationId: string | null = null;
  let outputType: string | null = null;
  let requestChoiceCount: number | null = null;
  let requestModel: string | null = null;
  let requestSeed: number | null = null;
  let requestStream: boolean | null = null;
  let requestFrequencyPenalty: number | null = null;
  let requestMaxTokens: number | null = null;
  let requestPresencePenalty: number | null = null;
  let requestStopSequences: string[] | null = null;
  let requestTemperature: number | null = null;
  let requestTopK: number | null = null;
  let requestTopP: number | null = null;
  let requestEncodingFormats: string[] | null = null;
  let responseFinishReasons: string[] | null = null;
  let responseId: string | null = null;
  let responseModel: string | null = null;
  let responseTimeToFirstChunk: number | null = null;
  let usageCacheCreationInputTokens: number | null = null;
  let usageCacheReadInputTokens: number | null = null;
  let usageInputTokens: number | null = null;
  let usageOutputTokens: number | null = null;
  let usageReasoningOutputTokens: number | null = null;
  let serverAddress: string | null = null;
  let serverPort: number | null = null;
  let embeddingsDimensionCount: number | null = null;
  let retrievalDataSourceId: string | null = null;
  let retrievalDocuments: JsonValue | null = null;
  let retrievalQueryText: string | null = null;
  let toolName: string | null = null;
  let toolCallId: string | null = null;
  let toolDescription: string | null = null;
  let toolType: string | null = null;
  let toolCallArguments: JsonValue | null = null;
  let toolCallResult: JsonValue | null = null;
  let inputMessages: JsonValue | null = null;
  let outputMessages: JsonValue | null = null;
  let systemInstructions: JsonValue | null = null;
  let toolDefinitions: JsonValue | null = null;
  let agentId: string | null = null;
  let agentName: string | null = null;
  let agentVersion: string | null = null;
  let agentDescription: string | null = null;
  let workflowName: string | null = null;

  for (const key in attributes) {
    const value = attributes[key];
    switch (key) {
      case 'gen_ai.operation.name':
        hasGenAIAttribute = true;
        operationName = stringValue(value);
        break;
      case 'gen_ai.provider.name':
        hasGenAIAttribute = true;
        providerName = stringValue(value);
        break;
      case 'error.type':
        errorType = stringValue(value);
        break;
      case 'gen_ai.conversation.id':
        hasGenAIAttribute = true;
        conversationId = stringValue(value);
        break;
      case 'gen_ai.output.type':
        hasGenAIAttribute = true;
        outputType = stringValue(value);
        break;
      case 'gen_ai.request.choice.count':
        hasGenAIAttribute = true;
        requestChoiceCount = intValue(value);
        break;
      case 'gen_ai.request.model':
        hasGenAIAttribute = true;
        requestModel = stringValue(value);
        break;
      case 'gen_ai.request.seed':
        hasGenAIAttribute = true;
        requestSeed = intValue(value);
        break;
      case 'gen_ai.request.stream':
        hasGenAIAttribute = true;
        requestStream = booleanValue(value);
        break;
      case 'gen_ai.request.frequency_penalty':
        hasGenAIAttribute = true;
        requestFrequencyPenalty = numberValue(value);
        break;
      case 'gen_ai.request.max_tokens':
        hasGenAIAttribute = true;
        requestMaxTokens = intValue(value);
        break;
      case 'gen_ai.request.presence_penalty':
        hasGenAIAttribute = true;
        requestPresencePenalty = numberValue(value);
        break;
      case 'gen_ai.request.stop_sequences':
        hasGenAIAttribute = true;
        requestStopSequences = stringArrayValue(value, options);
        break;
      case 'gen_ai.request.temperature':
        hasGenAIAttribute = true;
        requestTemperature = numberValue(value);
        break;
      case 'gen_ai.request.top_k':
        hasGenAIAttribute = true;
        requestTopK = numberValue(value);
        break;
      case 'gen_ai.request.top_p':
        hasGenAIAttribute = true;
        requestTopP = numberValue(value);
        break;
      case 'gen_ai.request.encoding_formats':
        hasGenAIAttribute = true;
        requestEncodingFormats = stringArrayValue(value, options);
        break;
      case 'gen_ai.response.finish_reasons':
        hasGenAIAttribute = true;
        responseFinishReasons = stringArrayValue(value, options);
        break;
      case 'gen_ai.response.id':
        hasGenAIAttribute = true;
        responseId = stringValue(value);
        break;
      case 'gen_ai.response.model':
        hasGenAIAttribute = true;
        responseModel = stringValue(value);
        break;
      case 'gen_ai.response.time_to_first_chunk':
        hasGenAIAttribute = true;
        responseTimeToFirstChunk = numberValue(value);
        break;
      case 'gen_ai.usage.cache_creation.input_tokens':
        hasGenAIAttribute = true;
        usageCacheCreationInputTokens = intValue(value);
        break;
      case 'gen_ai.usage.cache_read.input_tokens':
        hasGenAIAttribute = true;
        usageCacheReadInputTokens = intValue(value);
        break;
      case 'gen_ai.usage.input_tokens':
        hasGenAIAttribute = true;
        usageInputTokens = intValue(value);
        break;
      case 'gen_ai.usage.output_tokens':
        hasGenAIAttribute = true;
        usageOutputTokens = intValue(value);
        break;
      case 'gen_ai.usage.reasoning.output_tokens':
        hasGenAIAttribute = true;
        usageReasoningOutputTokens = intValue(value);
        break;
      case 'server.address':
        serverAddress = stringValue(value);
        break;
      case 'server.port':
        serverPort = intValue(value);
        break;
      case 'gen_ai.embeddings.dimension.count':
        hasGenAIAttribute = true;
        embeddingsDimensionCount = intValue(value);
        break;
      case 'gen_ai.data_source.id':
        hasGenAIAttribute = true;
        retrievalDataSourceId = stringValue(value);
        break;
      case 'gen_ai.retrieval.documents':
        hasGenAIAttribute = true;
        retrievalDocuments = structuredValue(value, options);
        break;
      case 'gen_ai.retrieval.query.text':
        hasGenAIAttribute = true;
        retrievalQueryText = stringValue(value);
        break;
      case 'gen_ai.tool.name':
        hasGenAIAttribute = true;
        toolName = stringValue(value);
        break;
      case 'gen_ai.tool.call.id':
        hasGenAIAttribute = true;
        toolCallId = stringValue(value);
        break;
      case 'gen_ai.tool.description':
        hasGenAIAttribute = true;
        toolDescription = stringValue(value);
        break;
      case 'gen_ai.tool.type':
        hasGenAIAttribute = true;
        toolType = stringValue(value);
        break;
      case 'gen_ai.tool.call.arguments':
        hasGenAIAttribute = true;
        toolCallArguments = structuredValue(value, options);
        break;
      case 'gen_ai.tool.call.result':
        hasGenAIAttribute = true;
        toolCallResult = structuredValue(value, options);
        break;
      case 'gen_ai.input.messages':
        hasGenAIAttribute = true;
        inputMessages = structuredValue(value, options);
        break;
      case 'gen_ai.output.messages':
        hasGenAIAttribute = true;
        outputMessages = structuredValue(value, options);
        break;
      case 'gen_ai.system_instructions':
        hasGenAIAttribute = true;
        systemInstructions = structuredValue(value, options);
        break;
      case 'gen_ai.tool.definitions':
        hasGenAIAttribute = true;
        toolDefinitions = structuredValue(value, options);
        break;
      case 'gen_ai.agent.id':
        hasGenAIAttribute = true;
        agentId = stringValue(value);
        break;
      case 'gen_ai.agent.name':
        hasGenAIAttribute = true;
        agentName = stringValue(value);
        break;
      case 'gen_ai.agent.version':
        hasGenAIAttribute = true;
        agentVersion = stringValue(value);
        break;
      case 'gen_ai.agent.description':
        hasGenAIAttribute = true;
        agentDescription = stringValue(value);
        break;
      case 'gen_ai.workflow.name':
        hasGenAIAttribute = true;
        workflowName = stringValue(value);
        break;
      default:
        if (key.startsWith('gen_ai.')) hasGenAIAttribute = true;
    }
  }

  if (!operationName && !hasGenAIAttribute) return null;

  return {
    span_type: inferGenAISpanType(operationName),
    operation_name: operationName,
    provider_name: providerName,
    error_type: errorType,
    conversation_id: conversationId,
    output_type: outputType,
    request: {
      choice_count: requestChoiceCount,
      model: requestModel,
      seed: requestSeed,
      stream: requestStream,
      frequency_penalty: requestFrequencyPenalty,
      max_tokens: requestMaxTokens,
      presence_penalty: requestPresencePenalty,
      stop_sequences: requestStopSequences,
      temperature: requestTemperature,
      top_k: requestTopK,
      top_p: requestTopP,
      encoding_formats: requestEncodingFormats,
    },
    response: {
      finish_reasons: responseFinishReasons,
      id: responseId,
      model: responseModel,
      time_to_first_chunk: responseTimeToFirstChunk,
    },
    usage: {
      cache_creation_input_tokens: usageCacheCreationInputTokens,
      cache_read_input_tokens: usageCacheReadInputTokens,
      input_tokens: usageInputTokens,
      output_tokens: usageOutputTokens,
      reasoning_output_tokens: usageReasoningOutputTokens,
    },
    cost: defaultGenAICost(),
    server: {
      address: serverAddress,
      port: serverPort,
    },
    embeddings: {
      dimension_count: embeddingsDimensionCount,
    },
    retrieval: {
      data_source_id: retrievalDataSourceId,
      documents: retrievalDocuments,
      query_text: retrievalQueryText,
    },
    tool: {
      name: toolName,
      call_id: toolCallId,
      description: toolDescription,
      type: toolType,
      call_arguments: toolCallArguments,
      call_result: toolCallResult,
    },
    content: {
      input_messages: inputMessages,
      output_messages: outputMessages,
      system_instructions: systemInstructions,
      tool_definitions: toolDefinitions,
    },
    agent: {
      id: agentId,
      name: agentName,
      version: agentVersion,
      description: agentDescription,
    },
    workflow: {
      name: workflowName,
    },
  };
}

export function genAIEventSemanticsFromLog(
  eventName: string | null,
  attributes: Record<string, unknown>,
  options?: AttributeSemanticsOptions,
): GenAIEventSemantics | null {
  if (!eventName?.startsWith('gen_ai.')) return null;

  if (eventName === 'gen_ai.evaluation.result') {
    return {
      event_name: eventName,
      inference: null,
      evaluation: {
        name: stringAttr(attributes, 'gen_ai.evaluation.name'),
        error_type: stringAttr(attributes, 'error.type'),
        score_label: stringAttr(attributes, 'gen_ai.evaluation.score.label'),
        score_value: numberAttr(attributes, 'gen_ai.evaluation.score.value'),
        explanation: stringAttr(attributes, 'gen_ai.evaluation.explanation'),
        response_id: stringAttr(attributes, 'gen_ai.response.id'),
      },
    };
  }

  return {
    event_name: eventName,
    inference: genAISemanticsFromAttributes(attributes, options),
    evaluation: null,
  };
}

export function genAIMetricSemanticsFromMetric(
  metricName: string,
  attributes: Record<string, unknown>,
): GenAIMetricSemantics | null {
  if (!metricName.startsWith('gen_ai.')) return null;
  return {
    metric_name: metricName,
    operation_name: stringAttr(attributes, 'gen_ai.operation.name'),
    provider_name: stringAttr(attributes, 'gen_ai.provider.name'),
    token_type: stringAttr(attributes, 'gen_ai.token.type'),
    request_model: stringAttr(attributes, 'gen_ai.request.model'),
    response_model: stringAttr(attributes, 'gen_ai.response.model'),
    error_type: stringAttr(attributes, 'error.type'),
    server: {
      address: stringAttr(attributes, 'server.address'),
      port: intAttr(attributes, 'server.port'),
    },
  };
}

function defaultGenAICost(): GenAICost {
  return {
    ...DEFAULT_GEN_AI_COST,
    cost_details: { ...DEFAULT_GEN_AI_COST.cost_details },
  };
}

function inferGenAISpanType(operationName: string | null): GenAISpanType {
  switch (operationName) {
    case 'embeddings':
      return 'embeddings';
    case 'retrieval':
      return 'retrieval';
    case 'execute_tool':
      return 'execute_tool';
    case 'create_agent':
      return 'create_agent';
    case 'invoke_agent':
      return 'invoke_agent';
    case 'invoke_workflow':
      return 'invoke_workflow';
    default:
      return 'inference';
  }
}

function stringAttr(attributes: Record<string, unknown>, key: string): string | null {
  return stringValue(attributes[key]);
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function numberAttr(attributes: Record<string, unknown>, key: string): number | null {
  return numberValue(attributes[key]);
}

function numberValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function intAttr(attributes: Record<string, unknown>, key: string): number | null {
  const value = numberValue(attributes[key]);
  return value == null ? null : Math.trunc(value);
}

function intValue(value: unknown): number | null {
  const parsed = numberValue(value);
  return parsed == null ? null : Math.trunc(parsed);
}

function booleanValue(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return null;
}

function stringArrayValue(raw: unknown, options?: AttributeSemanticsOptions): string[] | null {
  if (raw === undefined || raw === null) return null;
  const value =
    options?.trustedJsonValues && Array.isArray(raw)
      ? (raw as JsonValue[])
      : options?.trustedJsonValues && typeof raw !== 'string'
        ? null
        : toJsonValue(raw, { rejectInvalidJsonContainer: true });
  if (!Array.isArray(value)) return null;
  if (value.length > 1024) return null;
  for (let i = 0; i < value.length; i += 1) {
    if (typeof value[i] !== 'string') return null;
  }
  return value as string[];
}

function structuredValue(raw: unknown, options?: AttributeSemanticsOptions): JsonValue | null {
  if (raw === undefined || raw === null) return null;
  if (options?.trustedJsonValues && typeof raw !== 'string') return raw as JsonValue;
  return toJsonValue(raw, { rejectInvalidJsonContainer: true });
}
