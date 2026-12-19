import {
  conversationTrajectoryEvidenceForActivity,
  type ConversationEvidenceQueryService,
} from '@provon/observability/conversation/evidence-query-service';
import type { ConversationTrajectoryEvidence } from '@provon/observability/conversation/trajectory';
import { MemoryExtractionExecutor, type MemoryEvidenceReader } from './memory-extraction.js';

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

/**
 * Post-materialization producer for memory. Resolves the conversations behind
 * newly visible traces and runs the rule-driven extractor. Every write is
 * fingerprint-idempotent, so materialization replays are safe. Failures are
 * contained per conversation and never break the materialization drain, but
 * they are logged through the sink so a silently empty memory library is
 * diagnosable.
 */
export class MemoryExtractionRecorderImpl implements MemoryExtractionRecorder {
  constructor(
    private readonly evidence: ConversationEvidenceQueryService,
    private readonly executor: MemoryExtractionExecutor,
    private readonly logError: MemoryExtractionErrorSink = (message, error) =>
      console.error(message, error),
  ) {}

  async recordTraces(projectId: string, traceIds: readonly string[]): Promise<void> {
    if (traceIds.length === 0) return;
    let refs;
    try {
      refs = await this.evidence.conversationRefsForTraces(projectId, traceIds);
    } catch (error) {
      this.logError('[memory-extraction] failed to resolve conversations for traces', error);
      return;
    }
    const conversationIds = [...new Set(refs.map((ref) => ref.conversationId).filter(Boolean))];
    for (const conversationId of conversationIds) {
      try {
        const result = await this.executor.extractConversation(projectId, conversationId);
        const failures = result.skipped.filter((reason) => reason.startsWith('model_error:'));
        if (failures.length > 0) {
          this.logError(
            `[memory-extraction] conversation ${conversationId} skipped ${failures.length} rule(s): ${failures.join(', ')}`,
            undefined,
          );
        }
      } catch (error) {
        // A single conversation failure must not abort the batch; the
        // materialization watermark and fingerprint dedup allow a later replay.
        this.logError(`[memory-extraction] conversation ${conversationId} failed`, error);
      }
    }
  }
}
