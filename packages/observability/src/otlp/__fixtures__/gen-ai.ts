function attr(key: string, value: unknown) {
  return { key, value: toOtlpAnyValue(value) };
}

function toOtlpAnyValue(value: unknown): unknown {
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { boolValue: value };
  if (typeof value === 'number') {
    return Number.isInteger(value) ? { intValue: value } : { doubleValue: value };
  }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(toOtlpAnyValue) } };
  if (value && typeof value === 'object') {
    return {
      kvlistValue: {
        values: Object.entries(value as Record<string, unknown>).map(([key, nested]) =>
          attr(key, nested),
        ),
      },
    };
  }
  return {};
}

const inputMessages = [
  {
    role: 'user',
    parts: [{ type: 'text', content: 'Weather in Paris?' }],
  },
  {
    role: 'assistant',
    parts: [
      {
        type: 'tool_call',
        id: 'call_weather_1',
        name: 'get_weather',
        arguments: { location: 'Paris' },
      },
    ],
  },
  {
    role: 'tool',
    parts: [{ type: 'tool_call_response', id: 'call_weather_1', result: 'rainy, 57°F' }],
  },
];

const outputMessages = [
  {
    role: 'assistant',
    parts: [{ type: 'text', content: 'The weather in Paris is rainy and 57°F.' }],
    finish_reason: 'stop',
  },
];

const systemInstructions = [
  { type: 'text', content: 'You are a travel assistant.' },
  { type: 'text', content: 'Answer with weather-aware recommendations.' },
];

const toolDefinitions = [
  {
    type: 'function',
    name: 'get_weather',
    description: 'Get the current weather in a given location',
    parameters: {
      type: 'object',
      properties: {
        location: { type: 'string', description: 'City name' },
        unit: { type: 'string', enum: ['celsius', 'fahrenheit'] },
      },
      required: ['location'],
    },
  },
];

export const GEN_AI_OTLP_SAMPLE = {
  resourceSpans: [
    {
      scopeSpans: [
        {
          spans: [
            {
              traceId: 'gen-ai-trace-1',
              spanId: 'span-inference',
              name: 'chat gpt-4.1',
              kind: 3,
              startTimeUnixNano: '1700000000000000000',
              endTimeUnixNano: '1700000000400000000',
              status: { code: 1 },
              attributes: [
                attr('gen_ai.operation.name', 'chat'),
                attr('gen_ai.provider.name', 'openai'),
                attr('gen_ai.conversation.id', 'conv_weather_1'),
                attr('gen_ai.output.type', 'text'),
                attr('gen_ai.request.choice.count', 2),
                attr('gen_ai.request.model', 'gpt-4.1'),
                attr('gen_ai.request.seed', 100),
                attr('gen_ai.request.stream', true),
                attr('server.port', 443),
                attr('server.address', 'api.openai.com'),
                attr('gen_ai.request.frequency_penalty', 0.1),
                attr('gen_ai.request.max_tokens', 512),
                attr('gen_ai.request.presence_penalty', 0.2),
                attr('gen_ai.request.stop_sequences', ['forest', 'lived']),
                attr('gen_ai.request.temperature', 0.7),
                attr('gen_ai.request.top_k', 40),
                attr('gen_ai.request.top_p', 0.95),
                attr('gen_ai.response.finish_reasons', ['stop', 'length']),
                attr('gen_ai.response.id', 'chatcmpl-test-1'),
                attr('gen_ai.response.model', 'gpt-4.1-2025-04-14'),
                attr('gen_ai.response.time_to_first_chunk', 0.42),
                attr('gen_ai.usage.cache_creation.input_tokens', 25),
                attr('gen_ai.usage.cache_read.input_tokens', 50),
                attr('gen_ai.usage.input_tokens', 120),
                attr('gen_ai.usage.output_tokens', 180),
                attr('gen_ai.usage.reasoning.output_tokens', 30),
                attr('gen_ai.input.messages', inputMessages),
                attr('gen_ai.output.messages', outputMessages),
                attr('gen_ai.system_instructions', systemInstructions),
                attr('gen_ai.tool.definitions', toolDefinitions),
              ],
            },
            {
              traceId: 'gen-ai-trace-1',
              spanId: 'span-embeddings',
              parentSpanId: 'span-inference',
              name: 'embeddings text-embedding-3-large',
              kind: 3,
              startTimeUnixNano: '1700000000100000000',
              endTimeUnixNano: '1700000000150000000',
              status: { code: 1 },
              attributes: [
                attr('gen_ai.operation.name', 'embeddings'),
                attr('gen_ai.provider.name', 'openai'),
                attr('gen_ai.request.model', 'text-embedding-3-large'),
                attr('server.port', 443),
                attr('server.address', 'api.openai.com'),
                attr('gen_ai.embeddings.dimension.count', 1024),
                attr('gen_ai.request.encoding_formats', ['float', 'base64']),
                attr('gen_ai.response.model', 'text-embedding-3-large-2025-01-01'),
                attr('gen_ai.usage.input_tokens', 88),
              ],
            },
            {
              traceId: 'gen-ai-trace-1',
              spanId: 'span-retrieval',
              parentSpanId: 'span-inference',
              name: 'retrieval H7STPQYOND',
              kind: 3,
              startTimeUnixNano: '1700000000160000000',
              endTimeUnixNano: '1700000000200000000',
              status: { code: 1 },
              attributes: [
                attr('gen_ai.operation.name', 'retrieval'),
                attr('gen_ai.provider.name', 'openai'),
                attr('gen_ai.data_source.id', 'H7STPQYOND'),
                attr('gen_ai.request.model', 'gpt-4.1'),
                attr('server.port', 443),
                attr('server.address', 'api.openai.com'),
                attr('gen_ai.request.top_k', 3),
                attr('gen_ai.retrieval.query.text', 'What is the weather in Paris?'),
                attr('gen_ai.retrieval.documents', [
                  { id: 'doc_123', score: 0.95 },
                  { id: 'doc_456', score: 0.87 },
                  { id: 'doc_789', score: 0.82 },
                ]),
              ],
            },
            {
              traceId: 'gen-ai-trace-1',
              spanId: 'span-tool',
              parentSpanId: 'span-inference',
              name: 'execute_tool get_weather',
              kind: 1,
              startTimeUnixNano: '1700000000210000000',
              endTimeUnixNano: '1700000000300000000',
              status: { code: 2 },
              attributes: [
                attr('gen_ai.operation.name', 'execute_tool'),
                attr('gen_ai.tool.name', 'get_weather'),
                attr('error.type', 'timeout'),
                attr('gen_ai.tool.call.id', 'call_weather_1'),
                attr('gen_ai.tool.description', 'Get the current weather in a given location'),
                attr('gen_ai.tool.type', 'function'),
                attr('gen_ai.tool.call.arguments', { location: 'Paris', unit: 'fahrenheit' }),
                attr('gen_ai.tool.call.result', { error: 'provider timeout', retryable: true }),
              ],
            },
          ],
        },
      ],
    },
  ],
} as const;
