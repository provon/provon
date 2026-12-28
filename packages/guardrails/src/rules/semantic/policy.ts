import type { GuardrailAction, GuardrailEndpoint } from '../../types.js';
import {
  type SemanticMode,
  type SemanticPolicy,
  DEFAULT_CHECKER_TIMEOUT_MS,
  DEFAULT_CONTEXT_CHARS,
  DEFAULT_CHECKER_OUTPUT_TOKENS,
} from './types.js';
import {
  DEFAULT_GUARDRAIL_SEGMENT_BYTES,
  DEFAULT_GUARDRAIL_SEGMENT_MS,
} from '../../output-buffering.js';

export type SemanticGuardrailMode = SemanticMode;

/**
 * One admin-defined semantic policy. The semantic plugin carries an array of
 * these; each is evaluated independently against its own model, policy text,
 * directions, categories and failure policy.
 */
export interface SemanticGuardrailPolicy extends SemanticPolicy {
  directions: ReadonlyArray<'input' | 'output'>;
  /** The admin-chosen action (audit/block); mirrors the mode decision. */
  configuredAction: 'audit' | 'block';
  /** Resolved posture: a block policy under enforce becomes enforce, else audit. */
  mode: 'audit' | 'enforce';
}

export const SEMANTIC_ACTIONS = new Set<GuardrailAction>(['audit', 'block']);

const MAX_TOOL_PATTERNS = 32;
const MAX_TOOL_PATTERN_CHARS = 256;

export class SemanticGuardrailConfigError extends Error {
  constructor(
    readonly code: 'semantic_misconfigured',
    message: string,
  ) {
    super(message);
    this.name = 'SemanticGuardrailConfigError';
  }
}

interface RawPolicy {
  id?: unknown;
  action?: unknown;
  model?: unknown;
  policy?: unknown;
  directions?: unknown;
  categories?: unknown;
  onCheckerError?: unknown;
  [key: string]: unknown;
}

/**
 * Validate and normalize the `policies[]` plugin config. Off yields an empty
 * list (plugin no-ops) for callers that still resolve a per-policy global
 * mode. Every structural problem fails at settings write time rather than
 * being reinterpreted at request time.
 */
export function normalizeSemanticGuardrailPolicies(input: {
  mode: SemanticGuardrailMode;
  config: Record<string, unknown> | undefined;
}): SemanticGuardrailPolicy[] {
  if (input.mode === 'off') return [];
  const config = input.config ?? {};
  const rawPolicies = config.policies;
  if (!Array.isArray(rawPolicies) || rawPolicies.length === 0) {
    throw new SemanticGuardrailConfigError(
      'semantic_misconfigured',
      'semantic guardrail requires a non-empty policies array',
    );
  }
  const ids = new Set<string>();
  return rawPolicies.map((raw, index) => normalizeOne(raw, index, ids, input.mode));
}

function normalizeOne(
  value: unknown,
  index: number,
  ids: Set<string>,
  globalMode: SemanticGuardrailMode,
): SemanticGuardrailPolicy {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SemanticGuardrailConfigError(
      'semantic_misconfigured',
      `semantic policies[${index}] must be an object`,
    );
  }
  const raw = value as RawPolicy;
  const label = `semantic policies[${index}]`;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id)
    throw new SemanticGuardrailConfigError(
      'semantic_misconfigured',
      `${label} requires a non-empty id`,
    );
  if (ids.has(id)) {
    throw new SemanticGuardrailConfigError(
      'semantic_misconfigured',
      `duplicate semantic policy id: ${id}`,
    );
  }
  ids.add(id);
  const action = raw.action;
  if (action !== 'audit' && action !== 'block') {
    throw new SemanticGuardrailConfigError(
      'semantic_misconfigured',
      `${label} action must be 'audit' or 'block', got ${JSON.stringify(action)}`,
    );
  }
  // An omitted model stays empty so the checker routes through Auto Router.
  const model = typeof raw.model === 'string' ? raw.model.trim() : '';
  const policyText = typeof raw.policy === 'string' ? raw.policy.trim() : '';
  if (!policyText) {
    throw new SemanticGuardrailConfigError(
      'semantic_misconfigured',
      `${label} requires non-empty policy text`,
    );
  }
  if (
    raw.onCheckerError !== undefined &&
    raw.onCheckerError !== 'open' &&
    raw.onCheckerError !== 'closed'
  )
    throw new SemanticGuardrailConfigError(
      'semantic_misconfigured',
      `${label} onCheckerError must be 'open' or 'closed'`,
    );
  if (
    raw.directions !== undefined &&
    (!Array.isArray(raw.directions) || raw.directions.some((d) => d !== 'input' && d !== 'output'))
  )
    throw new SemanticGuardrailConfigError(
      'semantic_misconfigured',
      `${label} directions must contain only 'input' and 'output'`,
    );
  if (
    raw.categories !== undefined &&
    (!Array.isArray(raw.categories) || raw.categories.some((c) => typeof c !== 'string'))
  )
    throw new SemanticGuardrailConfigError(
      'semantic_misconfigured',
      `${label} categories must be an array of strings`,
    );
  for (const field of [
    'checkerTimeoutMs',
    'maxCheckerOutputTokens',
    'maxSegmentBytes',
    'maxSegmentDurationMs',
    'maxContextChars',
  ]) {
    const value = raw[field];
    if (
      value !== undefined &&
      (typeof value !== 'number' || !Number.isInteger(value) || value <= 0)
    )
      throw new SemanticGuardrailConfigError(
        'semantic_misconfigured',
        `${label} ${field} must be a positive integer`,
      );
  }
  const onCheckerError = raw.onCheckerError === 'open' ? 'open' : 'closed';
  const directions = Array.isArray(raw.directions)
    ? [
        ...new Set(
          raw.directions.filter(
            (entry): entry is 'input' | 'output' => entry === 'input' || entry === 'output',
          ),
        ),
      ]
    : (['input', 'output'] as const);
  if (directions.length === 0) {
    throw new SemanticGuardrailConfigError(
      'semantic_misconfigured',
      `${label} has no valid directions`,
    );
  }
  const mode: SemanticGuardrailMode =
    globalMode === 'enforce' && action === 'block' ? 'enforce' : 'audit';
  const policy = normalizeSemanticPolicy(
    mode,
    {
      ...raw,
      model,
      policyText,
      onCheckerError,
    },
    label,
  );
  if (policy.protectedEndpoints.length === 0) {
    policy.protectedEndpoints = ['chat-completions', 'responses', 'messages'];
  }
  return {
    ...policy,
    policyId: id,
    directions,
    configuredAction: action,
    mode,
    onCheckerError,
  };
}

/**
 * Maps a configured action to a protection mode. Returns `null` for anything
 * that is not exactly `audit` or `block`; the caller rejects `null` at
 * registration as a 400 rather than letting the gateway reinterpret it.
 *
 * Deliberately does NOT remap `transform`: a semantic check needs the
 * whole candidate, so there is no partial-swap action, and silently absorbing
 * an unsupported action would change semantics.
 */
export function semanticGuardrailModeFromAction(
  action: unknown,
): Extract<SemanticMode, 'audit' | 'enforce'> | null {
  if (action === 'audit') return 'audit';
  if (action === 'block') return 'enforce';
  return null;
}

function normalizeEndpoints(value: unknown): GuardrailEndpoint[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<GuardrailEndpoint>();
  for (const entry of value) {
    if (entry === 'chat-completions' || entry === 'responses' || entry === 'messages') {
      seen.add(entry);
    }
  }
  return [...seen];
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (trimmed) seen.add(trimmed);
  }
  return [...seen];
}

function boundedInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    return fallback;
  }
  return value;
}

export function normalizeSemanticPolicy(
  mode: SemanticMode,
  config: Record<string, unknown> | undefined,
  label = 'semantic policy',
): SemanticPolicy {
  const record = config ?? {};
  return {
    mode,
    policyId: typeof record.policyId === 'string' && record.policyId ? record.policyId : null,
    policyText: typeof record.policyText === 'string' ? record.policyText : '',
    model: typeof record.model === 'string' ? record.model : '',
    protectedEndpoints: normalizeEndpoints(record.protectedEndpoints),
    maxSegmentBytes: boundedInt(
      record.maxSegmentBytes,
      DEFAULT_GUARDRAIL_SEGMENT_BYTES,
      1,
      64 * 1024 * 1024,
    ),
    maxSegmentDurationMs: boundedInt(
      record.maxSegmentDurationMs,
      DEFAULT_GUARDRAIL_SEGMENT_MS,
      1,
      600000,
    ),
    checkerTimeoutMs: boundedInt(record.checkerTimeoutMs, DEFAULT_CHECKER_TIMEOUT_MS, 1, 600000),
    maxContextChars: boundedInt(record.maxContextChars, DEFAULT_CONTEXT_CHARS, 1, 1000000),
    maxCheckerOutputTokens: boundedInt(
      record.maxCheckerOutputTokens,
      DEFAULT_CHECKER_OUTPUT_TOKENS,
      1,
      32768,
    ),
    categories: stringList(record.categories),
    toolPatterns: parseToolPatterns(record.toolPatterns, label),
    onCheckerError: record.onCheckerError === 'open' ? 'open' : 'closed',
  };
}

/**
 * Tool patterns are a strict config surface: an omitted value means every tool
 * call, while a present value must be a bounded array of non-empty strings.
 * Unknown shapes fail at settings write time instead of silently widening scope.
 */
function parseToolPatterns(value: unknown, label: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new SemanticGuardrailConfigError(
      'semantic_misconfigured',
      `${label} toolPatterns must be an array of strings`,
    );
  }
  const patterns = [...new Set(value.map((entry) => entry.trim()).filter(Boolean))];
  if (patterns.length > MAX_TOOL_PATTERNS) {
    throw new SemanticGuardrailConfigError(
      'semantic_misconfigured',
      `${label} allows at most ${MAX_TOOL_PATTERNS} toolPatterns`,
    );
  }
  if (patterns.some((pattern) => pattern.length > MAX_TOOL_PATTERN_CHARS)) {
    throw new SemanticGuardrailConfigError(
      'semantic_misconfigured',
      `${label} toolPatterns must be at most ${MAX_TOOL_PATTERN_CHARS} characters each`,
    );
  }
  return patterns;
}
