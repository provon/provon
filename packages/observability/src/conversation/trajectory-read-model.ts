import type { ConversationTraceSpanGroup } from './span-forest.js';
import type { TraceSpanSummary } from '../trace/overview.js';
import type {
  TrajectoryMessageOutline,
  TrajectoryModelCallOutline,
  TrajectoryOperationOutline,
  TrajectoryStepContentRef,
} from './trajectory-outline.js';

/**
 * One model-decision and execution cycle in the conversation trajectory.
 *
 * `model_call` is the single foreground inference that anchors the step and
 * carries metadata only. `operations` are the tool, retrieval, agent, and
 * workflow operations attributed to that call by the trajectory projection
 * (they are not required to be direct OpenTelemetry child spans).
 *
 * The step is strictly bounded: `input_messages` / `output_messages` are
 * message outlines, never bodies. The full input delta (messages introduced
 * since the preceding foreground call) and output bodies are resolved on
 * demand through the trajectory content endpoint.
 */
export interface ConversationTrajectoryStep {
  /** Stable 1-based position within the complete conversation trajectory. */
  step_number: number;
  model_call: TrajectoryModelCallOutline;
  /** Exact storage keys required to hydrate this step's full messages. */
  content_ref: TrajectoryStepContentRef;
  operations: TrajectoryOperationOutline[];
  /** Outlines of the messages introduced since the previous foreground call. */
  input_messages: TrajectoryMessageOutline[];
  /** Outlines of the model call's output messages. */
  output_messages: TrajectoryMessageOutline[];
}

/**
 * A user-visible conversation turn derived from the foreground Agent transcript.
 * Turns are presentation groups rather than persisted telemetry identities.
 */
export interface ConversationTrajectoryTurn {
  /** Stable 1-based position within the complete conversation trajectory. */
  turn_number: number;
  steps: ConversationTrajectoryStep[];
}

export interface ConversationTrajectoryCursor {
  direction: 'before' | 'after';
  startedAt: number;
  traceId: string;
  spanId: string;
}

export interface ListConversationTrajectoryOptions {
  limit?: number;
  cursor?: ConversationTrajectoryCursor;
  /** Trace containing the initial route anchor. Mutually exclusive with cursor. */
  anchorTraceId?: string;
  /** Selected route span; resolves to its owning model call when present. */
  anchorSpanId?: string;
  signal?: AbortSignal;
}

export interface ConversationTrajectoryPage {
  turns: ConversationTrajectoryTurn[];
  /** Tree roots for exactly the traces represented by `turns`. */
  traceGroups: ConversationTraceSpanGroup[];
  /** Lightweight Tree nodes derived from the same evidence window as `turns`. */
  spanSummaries: TraceSpanSummary[];
  /** Number of span summaries present in this page. */
  totalSpanCount: number;
  /** True when the span budget omitted evidence from the scoped trace window. */
  spansTruncated: boolean;
  pagination: ConversationTrajectoryPagination;
}

export interface ConversationTrajectoryPagination {
  limit: number;
  /** Older complete turns relative to the current page. */
  prevCursor: ConversationTrajectoryCursor | null;
  /** Newer complete turns relative to the current page. */
  nextCursor: ConversationTrajectoryCursor | null;
}
