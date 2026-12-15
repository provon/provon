import type { RequestContext } from '@provon/auth/request-context';
import type { GatewayParsedRequest } from './parse.js';
import type {
  GatewayAttempt,
  GatewayAttemptResult,
  GatewayPreparedRequest,
} from '../attempt/types.js';
import type { GatewayProjectRuntimeSnapshot, GatewayRuntimeHints } from '../routing/types.js';
import type { GatewayErrorClassification } from '../attempt/error-classification.js';

export const GATEWAY_REQUEST_PHASES = [
  'request_context',
  'request_admission',
  'preflight',
  'request_transform',
  'route',
  'upstream_select',
] as const;

export const GATEWAY_ATTEMPT_PHASES = [
  'before_attempt',
  'upstream_dispatch',
  'after_attempt',
] as const;

export const GATEWAY_RESPONSE_PHASES = [
  'response_transform',
  'settle',
  'log',
  'request_complete',
] as const;

export const GATEWAY_STREAM_PHASES = ['stream_start', 'stream_chunk', 'stream_end'] as const;

export const GATEWAY_PLUGIN_PHASES = [
  ...GATEWAY_REQUEST_PHASES,
  ...GATEWAY_ATTEMPT_PHASES,
  ...GATEWAY_RESPONSE_PHASES,
  ...GATEWAY_STREAM_PHASES,
] as const;

export type GatewayPluginPhase = (typeof GATEWAY_PLUGIN_PHASES)[number];

export type GatewayAttemptPhase = (typeof GATEWAY_ATTEMPT_PHASES)[number];
export type GatewayStreamPhase = (typeof GATEWAY_STREAM_PHASES)[number];

/**
 * Self-declared grouping label owned by each plugin. Gateway never interprets
 * the vocabulary: capability plugins (for example guardrails) choose their own
 * labels, and the composition root or UI may group by them.
 */
export type GatewayPluginCategory = string;

export interface GatewayPipelineContext {
  request: Request;
  path: string;
  requestId: string;
  startedAtMs: number;
  requestBodyText: string;
  requestBodyBytes?: Uint8Array;
  parsedRequest?: GatewayParsedRequest;
  runtimeSnapshot?: GatewayProjectRuntimeSnapshot;
  runtimeHints?: GatewayRuntimeHints;
  attempts: GatewayAttempt[];
  state: Map<string, unknown>;
  currentPhase?: GatewayPluginPhase;
  requestContext?: RequestContext;
  execution?: GatewayAttemptResult;
  response?: Response;
  /** Assigned by the lifecycle owner; a caught platform exception is not completion. */
  completion?: 'completed' | 'platform_error';
}

export interface GatewayAttemptPipelineOutcome {
  status: number;
  errorType: string | null;
  errorClassification?: GatewayErrorClassification | null;
  errorMessage?: string;
  networkError?: boolean;
  retryCount: number;
  startedAtMs: number;
  endedAtMs: number;
  latencyMs: number;
  response?: Response;
}

export interface GatewayAttemptPipelineContext extends GatewayPipelineContext {
  attempt: GatewayAttempt;
  attemptIndex: number;
  prepared: GatewayPreparedRequest;
  retryCount: number;
  attemptState: Map<string, unknown>;
  outcome?: GatewayAttemptPipelineOutcome;
  skipAttempt?: { reason?: string; response?: Response };
  shouldFallback?: boolean;
  /**
   * The selected upstream response, mapped to the caller's shape, during
   * `after_attempt` on success. Plugins may replace it (e.g. to tee the body);
   * the executor returns whatever is left here. Distinct from `response`, which
   * is a plugin-authored short-circuit.
   */
  upstreamResponse?: Response;
}

export interface GatewayStreamChunkContext extends GatewayAttemptPipelineContext {
  chunkIndex: number;
  rawChunk: Uint8Array;
  streamChunk: Uint8Array;
  dropChunk?: boolean;
  terminateStream?: boolean;
}

export type GatewayPluginResult =
  | void
  | { kind: 'continue' }
  | { kind: 'halt'; reason?: string }
  | { kind: 'respond'; response: Response; halt?: boolean }
  | { kind: 'replace_request'; request?: Request; requestBodyText?: string }
  | { kind: 'set_attempts'; attempts: GatewayAttempt[] }
  | { kind: 'set_execution'; execution: GatewayAttemptResult }
  | { kind: 'skip_attempt'; reason?: string; response?: Response }
  | { kind: 'set_attempt_outcome'; outcome: GatewayAttemptPipelineOutcome }
  | { kind: 'set_fallback_decision'; shouldFallback: boolean }
  | { kind: 'replace_stream_chunk'; chunk: Uint8Array }
  | { kind: 'drop_stream_chunk' }
  /**
   * Interrupt a stream after delivery started (for example a policy decision
   * that can no longer be returned as a clean pre-flight rejection). The
   * runtime chooses this delivery path when a plugin blocks an in-flight
   * response rather than answering before the upstream is called.
   */
  | { kind: 'terminate'; reason?: string };

export type GatewayPluginHandler<TContext extends GatewayPipelineContext = GatewayPipelineContext> =
  (ctx: TContext) => GatewayPluginResult | Promise<GatewayPluginResult>;

export interface GatewayPlugin<TContext extends GatewayPipelineContext = GatewayPipelineContext> {
  id: string;
  category: GatewayPluginCategory;
  version: number;
  priority: number;
  phases: Partial<Record<GatewayPluginPhase, GatewayPluginHandler<TContext>>>;
}

export interface GatewayPipelineOptions<
  TContext extends GatewayPipelineContext = GatewayPipelineContext,
> {
  plugins: readonly GatewayPlugin<TContext>[];
  phases?: readonly GatewayPluginPhase[];
}

export class GatewayPipeline<TContext extends GatewayPipelineContext = GatewayPipelineContext> {
  private readonly phases: readonly GatewayPluginPhase[];
  private readonly pluginsByPhase: Map<GatewayPluginPhase, GatewayPlugin<TContext>[]>;

  constructor(options: GatewayPipelineOptions<TContext>) {
    this.phases = options.phases ?? GATEWAY_PLUGIN_PHASES;
    this.pluginsByPhase = indexPluginsByPhase(options.plugins, this.phases);
  }

  async run(ctx: TContext): Promise<TContext> {
    for (const phase of this.phases) {
      const shouldHalt = await this.runPhase(ctx, phase);
      if (shouldHalt) return ctx;
    }
    ctx.currentPhase = undefined;
    return ctx;
  }

  async runPhase(ctx: TContext, phase: GatewayPluginPhase): Promise<boolean> {
    ctx.currentPhase = phase;
    const plugins = this.pluginsByPhase.get(phase) ?? [];
    for (const plugin of plugins) {
      const handler = plugin.phases[phase];
      if (!handler) continue;
      const shouldHalt = applyGatewayPluginResult(ctx, await handler(ctx));
      if (shouldHalt) return true;
    }
    ctx.currentPhase = undefined;
    return false;
  }
}

function indexPluginsByPhase<TContext extends GatewayPipelineContext>(
  plugins: readonly GatewayPlugin<TContext>[],
  phases: readonly GatewayPluginPhase[],
): Map<GatewayPluginPhase, GatewayPlugin<TContext>[]> {
  const knownPhases = new Set(phases);
  const byPhase = new Map<GatewayPluginPhase, GatewayPlugin<TContext>[]>();
  for (const plugin of plugins) {
    for (const phase of Object.keys(plugin.phases) as GatewayPluginPhase[]) {
      if (!knownPhases.has(phase)) continue;
      const bucket = byPhase.get(phase) ?? [];
      bucket.push(plugin);
      byPhase.set(phase, bucket);
    }
  }
  for (const bucket of byPhase.values()) {
    bucket.sort((left, right) => compareGatewayPlugins(left, right));
  }
  return byPhase;
}

function compareGatewayPlugins<TContext extends GatewayPipelineContext>(
  left: GatewayPlugin<TContext>,
  right: GatewayPlugin<TContext>,
): number {
  return right.priority - left.priority || left.id.localeCompare(right.id);
}

function applyGatewayPluginResult<TContext extends GatewayPipelineContext>(
  ctx: TContext,
  result: GatewayPluginResult,
): boolean {
  if (!result || result.kind === 'continue') return false;
  if (result.kind === 'halt') return true;
  if (result.kind === 'respond') {
    ctx.response = result.response;
    return result.halt !== false;
  }
  if (result.kind === 'replace_request') {
    if (result.request) ctx.request = result.request;
    if (result.requestBodyText !== undefined) {
      ctx.requestBodyText = result.requestBodyText;
      ctx.requestBodyBytes = new TextEncoder().encode(result.requestBodyText);
      ctx.parsedRequest = undefined;
    }
    return false;
  }
  if (result.kind === 'set_attempts') {
    ctx.attempts = [...result.attempts];
    return false;
  }
  if (result.kind === 'set_execution') {
    ctx.execution = result.execution;
    return false;
  }
  if (result.kind === 'skip_attempt') {
    const attemptCtx = asAttemptContext(ctx);
    if (!attemptCtx) return true;
    attemptCtx.skipAttempt = { reason: result.reason, response: result.response };
    return true;
  }
  if (result.kind === 'set_attempt_outcome') {
    const attemptCtx = asAttemptContext(ctx);
    if (attemptCtx) attemptCtx.outcome = result.outcome;
    return false;
  }
  if (result.kind === 'set_fallback_decision') {
    const attemptCtx = asAttemptContext(ctx);
    if (attemptCtx) attemptCtx.shouldFallback = result.shouldFallback;
    return false;
  }
  if (result.kind === 'replace_stream_chunk') {
    const streamCtx = asStreamContext(ctx);
    if (streamCtx) streamCtx.streamChunk = result.chunk;
    return false;
  }
  if (result.kind === 'drop_stream_chunk') {
    const streamCtx = asStreamContext(ctx);
    if (streamCtx) streamCtx.dropChunk = true;
    return false;
  }
  if (result.kind === 'terminate') {
    const streamCtx = asStreamContext(ctx);
    if (streamCtx) {
      streamCtx.dropChunk = true;
      streamCtx.terminateStream = true;
      if (result.reason) streamCtx.attemptState.set('gateway.stream.abort_reason', result.reason);
    }
    return false;
  }
  return false;
}

function asAttemptContext(ctx: GatewayPipelineContext): GatewayAttemptPipelineContext | null {
  return 'attempt' in ctx && 'attemptState' in ctx ? (ctx as GatewayAttemptPipelineContext) : null;
}

function asStreamContext(ctx: GatewayPipelineContext): GatewayStreamChunkContext | null {
  return 'streamChunk' in ctx && 'chunkIndex' in ctx ? (ctx as GatewayStreamChunkContext) : null;
}
