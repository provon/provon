import { claimsPositiveOutcome, looksNegativeOutcome } from '../lexicon/outcome.js';
import type { CompiledLexicon } from '../lexicon/types.js';
import { maskCodeRegions } from './code-region-masking.js';
import type { DiagnosticTrajectoryEvent, DiagnosticTrajectoryEventStatus } from './model.js';

/**
 * Unified tool/execution outcome for the diagnostics layer.
 *
 * Two questions are answered here, and they must not be conflated:
 *
 * 1. {@link StructuredToolOutcome} — *what the fact layer can prove about one
 *    tool call/result*. It reads ONLY structured fact fields: the span status,
 *    the OTel `gen_ai.error.type`, the MCP JSON-RPC response status code, and a
 *    structured `exitCode` carried by the tool-result payload. It derives the
 *    failure *mechanism* (timeout / capability gap / permission refusal /
 *    protocol fault / generic exception) from those fields. It never inspects
 *    result prose, so an environment detector that asks "did the environment
 *    refuse this operation?" gets a structured boolean instead of a regex over
 *    stderr text that may or may not upgrade `event.status`.
 *
 * 2. {@link ToolResultOutcome} — *lexical success/failure inference* used when
 *    the fact layer left status `unknown` (the common case for data-returning
 *    tools). This is the text path and remains the single place that turns
 *    result text into a coarse success/failure verdict for recovery reasoning.
 *
 * Recovery evidence is cross-event and lives in {@link assessRecovery}; this
 * module only classifies one node.
 */

export type ToolFailureMechanism =
  | 'exception'
  | 'timeout'
  | 'capability_unavailable'
  | 'permission_denied'
  | 'network_failure';

export interface StructuredToolOutcome {
  /** Preserved fact-layer span status. */
  status: DiagnosticTrajectoryEventStatus;
  /** Coarse structured verdict: ok → success, error → failure, else unknown. */
  result: 'success' | 'failure' | 'unknown';
  /** OTel `gen_ai.error.type` stamped by the fact layer; null when absent. */
  errorType: string | null;
  /** MCP JSON-RPC response status code; null for non-MCP calls. */
  rpcStatusCode: string | null;
  /** Exit code read from a structured tool-result payload; null otherwise. */
  exitCode: number | null;
  /**
   * Mechanism derived from structured fields only. `null` when the fact layer
   * did not stamp a discriminator (the run may still be a crash, but its kind
   * is unproven — lexical detectors own that ambiguity, not environment ones).
   */
  mechanism: ToolFailureMechanism | null;
  /** The environment lacked the capability to perform the operation. */
  capabilityUnavailable: boolean;
  /** The operation was refused on authorization grounds. */
  permissionDenied: boolean;
  /** The operation timed out. */
  timeout: boolean;
}

const TIMEOUT_ERRTYPE_RE = /timeout|timed out|deadline.?exceeded/i;
const CAPABILITY_ERRTYPE_RE =
  /not.?found|no such (?:file|tool|command)|not installed|is not installed|unsupported|not available|does not exist|module.*not found|dependency.*(?:missing|not found)|method not found/i;
const PERMISSION_ERRTYPE_RE = /permission|eacces|forbidden|unauthorized|access denied|\b403\b/i;
const NETWORK_ERRTYPE_RE = /connection (?:refused|reset|closed)|network.?unreachable|econn/i;

/** MCP / JSON-RPC status codes that structurally denote a missing capability. */
const CAPABILITY_RPC_CODES: ReadonlySet<string> = new Set(['-32601']);
/** MCP / JSON-RPC status codes that structurally denote an authorization refusal. */
const PERMISSION_RPC_CODES: ReadonlySet<string> = new Set(['-32001', '-32003']);

function metadataString(event: DiagnosticTrajectoryEvent, key: string): string | null {
  const value = event.metadata?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Read a structured exit code out of a tool-result payload. Only explicit
 * process-exit fields are accepted — generic `code` / `statusCode` / `returnCode`
 * keys are NOT read because they routinely carry HTTP or business codes that
 * are unrelated to process exit and would make this a dead/ambiguous field.
 */
function readExitCode(toolResult: unknown): number | null {
  if (!toolResult || typeof toolResult !== 'object') return null;
  const record = toolResult as Record<string, unknown>;
  for (const key of ['exitCode', 'exit_code']) {
    const value = record[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  const inner = record.error;
  if (inner && typeof inner === 'object') {
    const innerRecord = inner as Record<string, unknown>;
    for (const key of ['exitCode', 'exit_code']) {
      const value = innerRecord[key];
      if (typeof value === 'number' && Number.isFinite(value)) return value;
    }
  }
  return null;
}

/** Shell exit codes with a well-defined environment/environment-auth meaning. */
const EXIT_COMMAND_NOT_FOUND = 127;
const EXIT_NOT_EXECUTABLE = 126;

/**
 * Classify one tool call/result from structured fact fields. This is the single
 * source of truth for "what kind of failure is this" for environment-class
 * detectors; it performs no prose inspection.
 *
 * A structured exit code is a first-class signal: `0` corroborates success, and
 * a non-zero exit code proves failure and (for well-known shell codes) names the
 * mechanism, even when the span status was left `unknown` by the adapter.
 */
export function classifyToolOutcome(event: DiagnosticTrajectoryEvent): StructuredToolOutcome {
  const errorType = metadataString(event, 'errorType');
  const rpcStatusCode = metadataString(event, 'rpcResponseStatusCode');
  const exitCode = readExitCode(event.toolResult);

  let mechanism: ToolFailureMechanism | null = null;
  let capabilityUnavailable = false;
  let permissionDenied = false;
  let timeout = false;

  // JSON-RPC / MCP status codes are themselves an error signal even when the
  // span status was not upgraded to ERROR by the adapter.
  const rpcIsCapability = rpcStatusCode !== null && CAPABILITY_RPC_CODES.has(rpcStatusCode);
  const rpcIsPermission = rpcStatusCode !== null && PERMISSION_RPC_CODES.has(rpcStatusCode);

  const exitIsFailure = exitCode !== null && exitCode !== 0;
  const exitIsSuccess = exitCode === 0;

  const failureSignaled =
    event.status === 'error' || rpcIsCapability || rpcIsPermission || exitIsFailure;

  if (failureSignaled) {
    const errorTypeText = errorType ?? '';
    if (TIMEOUT_ERRTYPE_RE.test(errorTypeText)) {
      timeout = true;
      mechanism = 'timeout';
    } else if (
      rpcIsCapability ||
      exitCode === EXIT_COMMAND_NOT_FOUND ||
      (errorTypeText.length > 0 && CAPABILITY_ERRTYPE_RE.test(errorTypeText))
    ) {
      capabilityUnavailable = true;
      mechanism = 'capability_unavailable';
    } else if (
      rpcIsPermission ||
      exitCode === EXIT_NOT_EXECUTABLE ||
      (errorTypeText.length > 0 && PERMISSION_ERRTYPE_RE.test(errorTypeText))
    ) {
      permissionDenied = true;
      mechanism = 'permission_denied';
    } else if (errorTypeText.length > 0 && NETWORK_ERRTYPE_RE.test(errorTypeText)) {
      mechanism = 'network_failure';
    } else {
      // The fact layer proved a failure (status error, RPC error code, or a
      // non-zero exit code) but stamped no finer discriminator. It is a generic
      // crash, not a proven environment gap.
      mechanism = 'exception';
    }
  }

  let result: StructuredToolOutcome['result'];
  // Contradictory structured facts fail closed: an explicit error status, RPC
  // error, or non-zero process exit must never be masked by an `ok` status or
  // exitCode 0 from another layer. This also keeps `result` consistent with a
  // non-null failure mechanism.
  if (failureSignaled) {
    result = 'failure';
  } else if (event.status === 'ok' || exitIsSuccess) {
    result = 'success';
  } else {
    result = 'unknown';
  }

  return {
    status: event.status,
    result,
    errorType,
    rpcStatusCode,
    exitCode,
    mechanism,
    capabilityUnavailable,
    permissionDenied,
    timeout,
  };
}

/**
 * Coarse lexical success/failure inference for recovery reasoning.
 *
 * Source adapters frequently cannot supply a reliable status (tool results are
 * left `unknown`), so both the failure and the success side are inferred from
 * the result text with the same discipline. Authored code is masked first.
 *
 * - `failure`: an explicit error status, or a genuine negative outcome cue in
 *   the execution output (never a cue inside authored source).
 * - `success`: an explicit ok status / positive completion cue, or a structured
 *   data payload (a JSON object/array with no negative cue) — the generic shape
 *   of a data-returning tool that completed normally.
 * - `unknown`: empty/unobserved/indeterminate output, so callers never mistake
 *   "no news" for success.
 */
export type ToolResultOutcome = 'success' | 'failure' | 'unknown';

const RESULT_LABEL_RE = /^\s*(?:tool result|current terminal screen|new terminal output)[:\s]*/i;

function looksLikeStructuredPayload(text: string): boolean {
  const trimmed = text.replace(RESULT_LABEL_RE, '').trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      JSON.parse(trimmed);
      return true;
    } catch {
      // A truncated/pretty payload may not fully parse; require the opening to
      // look like a JSON entity rather than arbitrary prose.
      return /^[[{][\s\S]*?[:}\]]/.test(trimmed);
    }
  }
  return false;
}

export function classifyToolResultOutcome(
  lexicon: CompiledLexicon,
  event: DiagnosticTrajectoryEvent,
): ToolResultOutcome {
  if (event.status === 'error') return 'failure';
  if (event.status === 'ok') return 'success';

  const raw = [event.title, event.content, event.outputPreview].filter(Boolean).join('\n');
  const text = maskCodeRegions(raw);
  if (!text.trim()) return 'unknown';

  if (looksNegativeOutcome(lexicon, text)) return 'failure';
  if (claimsPositiveOutcome(lexicon, text)) return 'success';
  if (looksLikeStructuredPayload(text)) return 'success';
  return 'unknown';
}
