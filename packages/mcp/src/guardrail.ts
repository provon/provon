import type { SpanEvent } from '@provon/telemetry-schema';
import type { McpCallToolOutput } from './connection-pool.js';
import type { McpToolRecord } from './tools.js';

/**
 * Runtime-agnostic MCP guardrail.
 *
 * This is a small, deterministic seam: the data plane never reaches for the LLM
 * gateway message model. What it enforces is the bounded, transport-neutral
 * contract every federated tool call must satisfy:
 *
 *   - arguments must be JSON-serializable and within a byte budget;
 *   - tool output must be JSON-serializable and within a byte budget;
 *   - callers cannot smuggle credential-shaped fields through tool arguments —
 *     the sealed outbound credential is the only auth channel, so embedded
 *     `authorization` / `cookie` / `password` / `token` / `api-key` material
 *     fails closed rather than being silently forwarded to a third party.
 *
 * Every branch fails closed: any serialization failure or budget overflow
 * denies the call. The guardrail never mutates the payload.
 */

export interface McpGuardrailResult {
  allowed: boolean;
  reason?: string;
  /** Bounded check facts; never raw arguments, result text or replacement values. */
  events?: readonly SpanEvent[];
  /** Redacted/filtered replacement when the raw output cannot be safely returned. */
  redacted?: unknown;
}

export interface McpGuardrail {
  scanInput(tool: McpToolRecord, args: unknown): Promise<McpGuardrailResult>;
  scanOutput(output: McpCallToolOutput, tool?: McpToolRecord): Promise<McpGuardrailResult>;
}

export interface McpGuardrailLimits {
  /** Max JSON-encoded bytes of tool arguments. Default 64 KiB. */
  maxInputBytes: number;
  /** Max JSON-encoded bytes of tool output content. Default 256 KiB. */
  maxOutputBytes: number;
}

export const DEFAULT_MCP_GUARDRAIL_LIMITS: McpGuardrailLimits = {
  maxInputBytes: 64 * 1024,
  maxOutputBytes: 256 * 1024,
};

/**
 * Fields that look like embedded credentials. Matching is case-insensitive on
 * the object key. Deliberately conservative: false positives (denying a benign
 * call) are recoverable by the caller; silently forwarding a leaked secret to
 * an upstream is not.
 */
const SENSITIVE_KEY_PATTERN =
  /^(authorization|proxy-authorization|cookie|set-cookie|password|passwd|secret|token|access[-_]?token|id[-_]?token|refresh[-_]?token|api[-_]?key|apikey|private[-_]?key)$/i;

function findSensitiveKey(value: unknown, depth: number, trail: string[]): string | null {
  if (depth > 6) return null;
  if (value === null || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findSensitiveKey(item, depth + 1, trail);
      if (hit) return hit;
    }
    return null;
  }
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) return trail.length ? `${trail.join('.')}.${key}` : key;
    const hit = findSensitiveKey(nested, depth + 1, [...trail, key]);
    if (hit) return hit;
  }
  return null;
}

function encodedBytes(value: unknown): number | null {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? null : new TextEncoder().encode(text).byteLength;
  } catch {
    return null;
  }
}

export interface McpGuardrailOptions {
  limits?: Partial<McpGuardrailLimits>;
}

/**
 * Build the default fail-closed MCP guardrail. Throws at composition time if the
 * configured limits are nonsensical (zero/negative), so a misconfigured data
 * plane cannot silently ship an open gateway.
 */
export function createMcpGuardrail(options: McpGuardrailOptions = {}): McpGuardrail {
  const limits: McpGuardrailLimits = {
    ...DEFAULT_MCP_GUARDRAIL_LIMITS,
    ...(options.limits ?? {}),
  };
  if (limits.maxInputBytes <= 0 || limits.maxOutputBytes <= 0) {
    throw new Error('MCP guardrail byte limits must be positive');
  }

  return {
    async scanInput(_tool: McpToolRecord, args: unknown): Promise<McpGuardrailResult> {
      if (args !== undefined) {
        const hit = findSensitiveKey(args, 0, []);
        if (hit) {
          return {
            allowed: false,
            reason: `Tool arguments contain a credential-shaped field '${hit}'. The sealed outbound credential is the only auth channel.`,
          };
        }
      }
      const size = encodedBytes(args ?? null);
      if (size === null) {
        return { allowed: false, reason: 'Tool arguments are not JSON-serializable.' };
      }
      if (size > limits.maxInputBytes) {
        return {
          allowed: false,
          reason: `Tool arguments are ${size} bytes, exceeding the ${limits.maxInputBytes}-byte guardrail budget.`,
        };
      }
      return { allowed: true };
    },

    async scanOutput(output: McpCallToolOutput): Promise<McpGuardrailResult> {
      const size = encodedBytes(output);
      if (size === null) {
        return { allowed: false, reason: 'Tool output is not JSON-serializable.' };
      }
      if (size > limits.maxOutputBytes) {
        return {
          allowed: false,
          reason: `Tool output is ${size} bytes, exceeding the ${limits.maxOutputBytes}-byte guardrail budget.`,
          redacted: {
            isError: true,
            content: [
              {
                type: 'text',
                text: 'Tool output exceeded the guardrail size budget and was withheld.',
              },
            ],
          },
        };
      }
      return { allowed: true };
    },
  };
}
