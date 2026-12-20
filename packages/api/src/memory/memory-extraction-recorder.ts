import {
  conversationTrajectoryEvidenceForActivity,
  type ConversationEvidenceQueryService,
} from '@provon/observability/conversation/evidence-query-service';
import type { ConversationTrajectoryEvidence } from '@provon/observability/conversation/trajectory';
import { MemoryExtractionExecutor, type MemoryEvidenceReader } from './memory-extraction.js';
import {
  hashMemoryExtractionSpanId,
  type MemoryExtractionSpanSink,
} from './memory-extraction-span.js';

/**
 * Adapts the neutral conversation evidence query service to the memory
 * executor's reader port. The authoritative activity watermark supplies the
 * trajectory window so clock skew cannot widen or shrink the evidence.
 */
export class TraceConversationEvidenceReader implements MemoryEvidenceReader {
  constructor(private readonly evidence: ConversationEvidenceQueryService) {}

  async read(
    projectId: string,
    conversationId: string,
  ): Promise<ConversationTrajectoryEvidence | null> {
    const activity = await this.evidence.conversationActivity(projectId, conversationId);
    if (!activity) return null;
    return conversationTrajectoryEvidenceForActivity(this.evidence, projectId, activity);
  }
}

export interface MemoryExtractionRecorder {
  recordTraces(projectId: string, traceIds: readonly string[]): Promise<void>;
}

export type MemoryExtractionErrorSink = (message: string, error: unknown) => void;

export interface MemoryExtractionRecorderOptions {
  logError?: MemoryExtractionErrorSink;
  /** Writes the screening/extraction outcome onto the source traces. */
  spanSink?: MemoryExtractionSpanSink;
}

/**
 * Post-materialization producer for memory. Resolves the conversations behind
 * newly visible traces and runs the rule-driven extractor. Every write is
 * fingerprint-idempotent, so materialization replays are safe. Failures are
 * contained per conversation and never break the materialization drain, but
 * they are logged through the sink so a silently empty memory library is
 * diagnosable. The screening decision is additionally emitted as a telemetry
 * span on the source trace.
 */
export class MemoryExtractionRecorderImpl implements MemoryExtractionRecorder {
  private readonly logError: MemoryExtractionErrorSink;

  constructor(
    private readonly evidence: ConversationEvidenceQueryService,
    private readonly executor: MemoryExtractionExecutor,
    private readonly options: MemoryExtractionRecorderOptions = {},
  ) {
    this.logError = options.logError ?? ((message, error) => console.error(message, error));
  }

  async recordTraces(projectId: string, traceIds: readonly string[]): Promise<void> {
    if (traceIds.length === 0) return;
    let refs;
    try {
      refs = await this.evidence.conversationRefsForTraces(projectId, traceIds);
    } catch (error) {
      this.logError('[memory-extraction] failed to resolve conversations for traces', error);
      return;
    }

    // Preserve which source traces each conversation was observed on so the
    // extraction span can be attached to every relevant trace.
    const traceIdsByConversation = new Map<string, string[]>();
    for (const ref of refs) {
      if (!ref?.conversationId || !ref.traceId) continue;
      const list = traceIdsByConversation.get(ref.conversationId) ?? [];
      if (!list.includes(ref.traceId)) list.push(ref.traceId);
      traceIdsByConversation.set(ref.conversationId, list);
    }

    for (const [conversationId, conversationTraceIds] of traceIdsByConversation) {
      const startedAt = Date.now();
      // Attach the model GenAI spans to one deterministic primary trace and
      // nest them under the memory extraction span we are about to write.
      const primaryTraceId = [...conversationTraceIds].sort()[0]!;
      const parentSpanId = hashMemoryExtractionSpanId(conversationId, primaryTraceId);
      let result;
      try {
        result = await this.executor.extractConversation(projectId, conversationId, {
          trace: { traceId: primaryTraceId, parentSpanId },
        });
      } catch (error) {
        // A single conversation failure must not abort the batch; the
        // materialization watermark and fingerprint dedup allow a later replay.
        this.logError(`[memory-extraction] conversation ${conversationId} failed`, error);
        continue;
      }
      const finishedAt = Date.now();

      const failures = result.skipped.filter((reason) => reason.startsWith('model_error:'));
      if (failures.length > 0) {
        this.logError(
          `[memory-extraction] conversation ${conversationId} extraction failed: ${failures.join(', ')}`,
          undefined,
        );
      }

      // No active memory policy means the feature is unconfigured for this
      // project: do not emit noise spans.
      if (this.options.spanSink && result.focusPoints > 0) {
        try {
          await this.options.spanSink.record({
            projectId,
            conversationId,
            traceIds: conversationTraceIds,
            result,
            startedAt,
            finishedAt,
            modelSpans: result.modelSpans,
          });
        } catch (error) {
          // Observability must never break extraction or the materialization drain.
          this.logError('[memory-extraction] failed to record extraction span', error);
        }
      }
    }
  }
}
