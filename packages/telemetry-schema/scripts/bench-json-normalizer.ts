import {
  genAISemanticsFromAttributes,
  toJsonValue,
  validateJsonValue,
  type JsonValue,
} from '../src/index.js';

interface BenchOptions {
  iterations: number;
  warmup: number;
  deepDepth: number;
}

interface BenchResult {
  scenario: string;
  implementation: string;
  iterations: number;
  totalMs: number;
  opsPerSec: number;
  error: string | null;
}

interface ProbeResult {
  scenario: string;
  implementation: string;
  totalMs: number;
  outcome: string;
}

const options = parseArgs(process.argv.slice(2));
let sink = 0;

const flatJsonObject = {
  location: 'Paris',
  unit: 'fahrenheit',
  count: 3,
  retryable: true,
};
const flatJsonText = JSON.stringify(flatJsonObject);
const smallJsonObject = {
  location: 'Paris',
  unit: 'fahrenheit',
  filters: ['current', 'hourly'],
  retryable: true,
  limits: { max: 10, confidence: 0.82 },
};
const smallJsonText = JSON.stringify(smallJsonObject);
const genAIAttributes = {
  'gen_ai.operation.name': 'execute_tool',
  'gen_ai.tool.name': 'get_weather',
  'gen_ai.tool.call.id': 'call_weather_1',
  'gen_ai.tool.call.arguments': smallJsonText,
  'gen_ai.tool.call.result': { status: 'ok', observations: ['rain', 'wind'] },
};

const realisticToolArguments = {
  query: 'checkout failure after payment authorization',
  filters: {
    project_id: 'proj_live',
    environment: 'production',
    status: 'ERROR',
    time_range: {
      from: '2026-06-29T14:00:00.000Z',
      to: '2026-06-29T14:30:00.000Z',
    },
  },
  include_snippets: true,
  limit: 5,
};
const realisticToolArgumentsText = JSON.stringify(realisticToolArguments);
const realisticMessages = [
  {
    role: 'user',
    content: [{ type: 'text', text: 'Why did checkout fail in production?' }],
  },
  {
    role: 'assistant',
    tool_calls: [
      {
        id: 'call_search_1',
        type: 'function',
        function: {
          name: 'search_traces',
          arguments: realisticToolArguments,
        },
      },
    ],
  },
  {
    role: 'tool',
    tool_call_id: 'call_search_1',
    content: [{ type: 'text', text: '2 matching production traces found.' }],
  },
];
const realisticRetrievalDocuments = [
  {
    id: 'trace_01J2A8',
    score: 0.94,
    title: 'Checkout workflow failed after authorize_payment',
    metadata: { environment: 'production', service: 'checkout-agent', span_id: 'span_tool_1' },
  },
  {
    id: 'trace_01J2A9',
    score: 0.88,
    title: 'Payment provider timeout and retry',
    metadata: { environment: 'production', service: 'payment-router', span_id: 'span_model_2' },
  },
];

const benchmarkPairs = [
  {
    scenario: 'json.validate.flat-object',
    iterations: options.iterations,
    legacy: () => legacyIsJsonValue(flatJsonObject),
    current: () => validateJsonValue(flatJsonObject).ok,
  },
  {
    scenario: 'json.decode-string.flat-object',
    iterations: options.iterations,
    legacy: () => legacyToJsonValue(flatJsonText),
    current: () => toJsonValue(flatJsonText),
  },
  {
    scenario: 'json.validate.small-object',
    iterations: options.iterations,
    legacy: () => legacyIsJsonValue(smallJsonObject),
    current: () => validateJsonValue(smallJsonObject).ok,
  },
  {
    scenario: 'json.decode-string.small-object',
    iterations: options.iterations,
    legacy: () => legacyToJsonValue(smallJsonText),
    current: () => toJsonValue(smallJsonText),
  },
  {
    scenario: 'json.validate.realistic-messages',
    iterations: options.iterations,
    legacy: () => legacyIsJsonValue(realisticMessages),
    current: () => validateJsonValue(realisticMessages).ok,
  },
  {
    scenario: 'json.validate.realistic-retrieval-docs',
    iterations: options.iterations,
    legacy: () => legacyIsJsonValue(realisticRetrievalDocuments),
    current: () => validateJsonValue(realisticRetrievalDocuments).ok,
  },
  {
    scenario: 'json.decode-string.realistic-tool-args',
    iterations: options.iterations,
    legacy: () => legacyToJsonValue(realisticToolArgumentsText),
    current: () => toJsonValue(realisticToolArgumentsText),
  },
  {
    scenario: 'genai.tool-args.small-json-string',
    iterations: options.iterations,
    legacy: () => legacyGenAISemanticsFromAttributes(genAIAttributes),
    current: () => genAISemanticsFromAttributes(genAIAttributes),
  },
  {
    scenario: 'genai.tool-args.realistic-json-string',
    iterations: options.iterations,
    legacy: () =>
      legacyGenAISemanticsFromAttributes({
        'gen_ai.operation.name': 'execute_tool',
        'gen_ai.tool.name': 'search_traces',
        'gen_ai.tool.call.id': 'call_search_1',
        'gen_ai.tool.call.arguments': realisticToolArgumentsText,
        'gen_ai.tool.call.result': { status: 'ok', documents: realisticRetrievalDocuments },
      }),
    current: () =>
      genAISemanticsFromAttributes({
        'gen_ai.operation.name': 'execute_tool',
        'gen_ai.tool.name': 'search_traces',
        'gen_ai.tool.call.id': 'call_search_1',
        'gen_ai.tool.call.arguments': realisticToolArgumentsText,
        'gen_ai.tool.call.result': { status: 'ok', documents: realisticRetrievalDocuments },
      }),
  },
];

const benchResults: BenchResult[] = [];
for (const pair of benchmarkPairs) {
  benchResults.push(
    runBench(pair.scenario, 'legacy-recursive', pair.iterations, options.warmup, pair.legacy),
  );
  benchResults.push(
    runBench(pair.scenario, 'bounded-fast', pair.iterations, options.warmup, pair.current),
  );
}

const deepJsonText = nestedArrayJsonString(options.deepDepth);
const deepJsonValue = nestedArrayValue(options.deepDepth);
const probeResults: ProbeResult[] = [
  runProbe('json.validate.over-depth-value', 'legacy-recursive', () =>
    legacyIsJsonValue(deepJsonValue),
  ),
  runProbe('json.validate.over-depth-value', 'bounded-fast', () =>
    validateJsonValue(deepJsonValue),
  ),
  runProbe('genai.tool-args.over-depth-json-string', 'legacy-recursive', () =>
    legacyGenAISemanticsFromAttributes({
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.call.arguments': deepJsonText,
    }),
  ),
  runProbe('genai.tool-args.over-depth-json-string', 'bounded-fast', () =>
    genAISemanticsFromAttributes({
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.call.arguments': deepJsonText,
    }),
  ),
];

printBenchResults(benchResults);
printProbeResults(probeResults);

if (sink === Number.MIN_SAFE_INTEGER) console.log('sink', sink);

function runBench(
  scenario: string,
  implementation: BenchResult['implementation'],
  iterations: number,
  warmup: number,
  fn: () => unknown,
): BenchResult {
  try {
    for (let i = 0; i < warmup; i += 1) consume(fn());
    const started = globalThis.performance.now();
    for (let i = 0; i < iterations; i += 1) consume(fn());
    const totalMs = globalThis.performance.now() - started;
    return {
      scenario,
      implementation,
      iterations,
      totalMs,
      opsPerSec: iterations / (totalMs / 1000),
      error: null,
    };
  } catch (err) {
    return {
      scenario,
      implementation,
      iterations,
      totalMs: 0,
      opsPerSec: 0,
      error: errorName(err),
    };
  }
}

function runProbe(
  scenario: string,
  implementation: ProbeResult['implementation'],
  fn: () => unknown,
): ProbeResult {
  const started = globalThis.performance.now();
  try {
    const value = fn();
    consume(value);
    return {
      scenario,
      implementation,
      totalMs: globalThis.performance.now() - started,
      outcome: probeOutcome(value),
    };
  } catch (err) {
    return {
      scenario,
      implementation,
      totalMs: globalThis.performance.now() - started,
      outcome: errorName(err),
    };
  }
}

function probeOutcome(value: unknown): string {
  if (typeof value === 'boolean') return `returned ${value}`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record['ok'] === 'boolean') {
      return record['ok'] ? 'accepted' : `rejected: ${String(record['reason'] ?? 'unknown')}`;
    }
    const tool = record['tool'];
    if (tool && typeof tool === 'object') {
      const args = (tool as Record<string, unknown>)['call_arguments'];
      return args === null ? 'tool_args=null' : 'tool_args=present';
    }
    return `keys=${Object.keys(record).length}`;
  }
  return 'ok';
}

function printBenchResults(results: BenchResult[]): void {
  console.log('Telemetry schema JSON normalizer benchmark');
  console.log(
    `iterations=${options.iterations} warmup=${options.warmup} deepDepth=${options.deepDepth}`,
  );
  console.log('');
  console.log(
    [
      pad('scenario', 38),
      pad('implementation', 18),
      pad('iters', 10),
      pad('ms', 12),
      pad('ops/sec', 14),
      pad('vs baseline', 12),
    ].join('  '),
  );
  console.log('-'.repeat(112));

  const baselineByScenario = new Map<string, BenchResult>();
  for (const result of results) {
    if (!baselineByScenario.has(result.scenario)) baselineByScenario.set(result.scenario, result);
  }

  for (const result of results) {
    const baseline = baselineByScenario.get(result.scenario);
    const ratio =
      result !== baseline && baseline && baseline.opsPerSec > 0
        ? `${(result.opsPerSec / baseline.opsPerSec).toFixed(2)}x`
        : '-';
    console.log(
      [
        pad(result.scenario, 38),
        pad(result.implementation, 18),
        pad(String(result.iterations), 10),
        pad(result.error ? result.error : result.totalMs.toFixed(2), 12),
        pad(result.error ? '-' : result.opsPerSec.toFixed(0), 14),
        pad(result.error ? '-' : ratio, 12),
      ].join('  '),
    );
  }
}

function printProbeResults(results: ProbeResult[]): void {
  console.log('');
  console.log('Pathological over-depth probes');
  console.log(
    [pad('scenario', 42), pad('implementation', 18), pad('ms', 12), pad('outcome', 30)].join('  '),
  );
  console.log('-'.repeat(108));
  for (const result of results) {
    console.log(
      [
        pad(result.scenario, 42),
        pad(result.implementation, 18),
        pad(result.totalMs.toFixed(2), 12),
        pad(result.outcome, 30),
      ].join('  '),
    );
  }
}

function legacyDecodeMaybeJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return value;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return value;
  }
}

function legacyIsJsonValue(value: unknown): value is JsonValue {
  if (value === null) return true;
  const valueType = typeof value;
  if (valueType === 'string' || valueType === 'boolean') return true;
  if (valueType === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(legacyIsJsonValue);
  if (valueType === 'object') {
    return Object.values(value as Record<string, unknown>).every(legacyIsJsonValue);
  }
  return false;
}

function legacyToJsonValue(value: unknown): JsonValue | null {
  const decoded = legacyDecodeMaybeJson(value);
  return legacyIsJsonValue(decoded) ? decoded : null;
}

function legacyStructuredAttr(attributes: Record<string, unknown>, key: string): JsonValue | null {
  return legacyToJsonValue(attributes[key]);
}

function legacyGenAISemanticsFromAttributes(attributes: Record<string, unknown>): unknown {
  return {
    span_type: 'execute_tool',
    operation_name: attributes['gen_ai.operation.name'] ?? null,
    tool: {
      name: attributes['gen_ai.tool.name'] ?? null,
      call_id: attributes['gen_ai.tool.call.id'] ?? null,
      call_arguments: legacyStructuredAttr(attributes, 'gen_ai.tool.call.arguments'),
      call_result: legacyStructuredAttr(attributes, 'gen_ai.tool.call.result'),
    },
  };
}

function nestedArrayValue(depth: number): unknown {
  let value: unknown = null;
  for (let i = 0; i < depth; i += 1) value = [value];
  return value;
}

function nestedArrayJsonString(depth: number): string {
  let value = 'null';
  for (let i = 0; i < depth; i += 1) value = `[${value}]`;
  return value;
}

function consume(value: unknown): void {
  if (value === null || value === undefined) {
    sink += 1;
  } else if (typeof value === 'boolean') {
    sink += value ? 1 : 0;
  } else if (typeof value === 'number') {
    sink += value & 1;
  } else if (typeof value === 'string') {
    sink += value.length & 1;
  } else if (Array.isArray(value)) {
    sink += value.length & 1;
  } else if (typeof value === 'object') {
    sink += Object.keys(value).length & 1;
  }
}

function parseArgs(args: string[]): BenchOptions {
  const out: BenchOptions = {
    iterations: 50_000,
    warmup: 2_000,
    deepDepth: 20_000,
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--') continue;
    if (arg === '--help' || arg === '-h') usage();
    if (arg === '--iterations') out.iterations = positiveInt(args[++i], '--iterations');
    else if (arg.startsWith('--iterations=')) {
      out.iterations = positiveInt(arg.slice('--iterations='.length), '--iterations');
    } else if (arg === '--warmup') {
      out.warmup = positiveInt(args[++i], '--warmup');
    } else if (arg.startsWith('--warmup=')) {
      out.warmup = positiveInt(arg.slice('--warmup='.length), '--warmup');
    } else if (arg === '--deep-depth') {
      out.deepDepth = positiveInt(args[++i], '--deep-depth');
    } else if (arg.startsWith('--deep-depth=')) {
      out.deepDepth = positiveInt(arg.slice('--deep-depth='.length), '--deep-depth');
    } else {
      throw new Error(`unknown option "${arg}"`);
    }
  }

  return out;
}

function positiveInt(value: string | undefined, name: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0)
    throw new Error(`${name} must be a positive integer`);
  return parsed;
}

function pad(value: string, width: number): string {
  return value.length >= width ? value : `${value}${' '.repeat(width - value.length)}`;
}

function errorName(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}

function usage(): never {
  console.log(`Usage:
  pnpm --filter @provon/telemetry-schema bench:json
  pnpm --filter @provon/telemetry-schema bench:json -- --iterations 100000 --deep-depth 20000

Options:
  --iterations N          Iterations for JSON / GenAI microbenchmarks. Default 50000.
  --warmup N              Warmup iterations per case. Default 2000.
  --deep-depth N          Nesting depth for pathological probes. Default 20000.`);
  process.exit(0);
}
