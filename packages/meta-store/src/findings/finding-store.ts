import type { FindingsDb } from '../db/scopes.js';
import { assertJsonByteSize } from '../db/json-size.js';
import { and, desc, eq, gte, inArray, lt, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { upsertFindingConversationOccurrence } from '@provon/diagnostics/findings/occurrences';
import type { FindingConversationOccurrence } from '@provon/diagnostics/findings/occurrences';
import type { Finding, FindingListItem } from '@provon/diagnostics/findings/finding';
import {
  findingStage,
  findingRegressionPriority,
  severityRank,
} from '@provon/diagnostics/findings/ranking';
import { BUILTIN_FINDING_TYPE_SET } from '@provon/diagnostics/taxonomy/catalog';
import {
  HIGH_FINDING_SEVERITIES,
  normalizeFindingStatsBucketMs,
  type FindingStats,
  type GetFindingStatsOptions,
} from '@provon/diagnostics/findings/stats';
import type {
  FindingObservationRelation,
  FindingDismissalReason,
  FindingResolutionStatus,
  FindingReviewHistoryEntry,
  FindingReviewStatus,
} from '@provon/diagnostics/types';
import type {
  FindingFilterCounts,
  FindingFilters,
  FindingStore,
  FindingTracker,
  FindingTrackerCounts,
  FindingListCursor,
  FindingListOptions,
  FindingPage,
  RecordFindingAnalysisInput,
  UpsertFindingInput,
  UpdateFindingInput,
} from '@provon/diagnostics/findings/store';
import {
  hashFindingReviewHistoryId,
  hashFindingCausalRelationId,
} from '@provon/diagnostics/identities';

import {
  findings,
  findingConversations,
  findingHandoffs,
  findingObservationRelations,
  findingReviewHistory,
  findingWorkItems,
} from '../schema/index.js';
import type { FindingChangeObserver, FindingChangeKind } from './finding-change-observer.js';

type FindingRow = typeof findings.$inferSelect;
type FindingConversationRow = typeof findingConversations.$inferSelect;

const rootFinding = alias(findings, 'causal_root_finding');
const symptomFinding = alias(findings, 'causal_symptom_finding');

/**
 * Maximum compare-and-swap attempts before giving up on a single finding write.
 *
 * Each attempt re-reads the row's `update_revision`, recomputes the merged
 * state in TypeScript, and issues an UPDATE whose WHERE clause requires the
 * just-read revision. A conflict means another writer changed the row between
 * the read and the write; we retry from the top. Five attempts cover realistic
 * low-contention finding writes without spinning indefinitely.
 */
const MAX_CAS_ATTEMPTS = 5;

/**
 * Thrown when a finding write cannot converge after {@link MAX_CAS_ATTEMPTS}
 * CAS retries. Callers (analysis pipeline) should treat this as a transient
 * failure and re-run the analysis revision.
 */
export class FindingCasConflictError extends Error {
  override readonly name = 'FindingCasConflictError';
  constructor(
    readonly projectId: string,
    /** Cluster fingerprint for upsert paths; finding id for update paths. */
    readonly targetKey: string,
    readonly attempts: number,
  ) {
    super(
      `Finding CAS conflict exhausted after ${attempts} attempts for project ${projectId} target ${targetKey}`,
    );
  }
}

export class DrizzleFindingStore implements FindingStore {
  constructor(
    private readonly db: FindingsDb,
    private readonly changeObserver?: FindingChangeObserver,
  ) {}

  private async notifyChange(
    projectId: string,
    finding: Finding,
    change: FindingChangeKind,
  ): Promise<void> {
    if (!this.changeObserver) return;
    await this.changeObserver.onFindingChange(projectId, finding, change);
  }

  async recordFindingAnalysis(
    projectId: string,
    input: RecordFindingAnalysisInput,
  ): Promise<Finding[]> {
    const recorded: Finding[] = [];
    const findingIdByObservation = new Map<string, string>();
    for (const entry of input.findings) {
      const finding = await this.upsertFinding(projectId, entry.finding);
      recorded.push(finding);
      findingIdByObservation.set(entry.observationFingerprint, finding.id);
    }

    await this.replaceObservationRelations(projectId, {
      conversationId: input.conversationId,
      analysisRevision: input.analysisRevision,
      relations: input.causalRelations.flatMap((relation) => {
        const rootFindingId = findingIdByObservation.get(relation.rootObservationFingerprint);
        const symptomFindingId = findingIdByObservation.get(relation.symptomObservationFingerprint);
        if (!rootFindingId || !symptomFindingId || rootFindingId === symptomFindingId) return [];
        return [{ ...relation, rootFindingId, symptomFindingId }];
      }),
    });
    return recorded;
  }

  async upsertFinding(projectId: string, input: UpsertFindingInput): Promise<Finding> {
    assertValidCategoryKey(input.categoryKey);
    assertValidAdmissionSource(input.admissionSource);
    assertJsonByteSize(input.metadata, 'Finding metadata');
    assertJsonByteSize(input.evidenceRefs, 'Finding evidence');
    assertJsonByteSize(input.evidenceWindow, 'Finding evidence window');

    for (let attempt = 1; attempt <= MAX_CAS_ATTEMPTS; attempt += 1) {
      try {
        const result = await this.tryUpsertFindingCas(projectId, input);
        if (result) return result;
      } catch (error) {
        if (isSqliteBusy(error)) {
          await waitForCasRetry(attempt);
          continue;
        }
        throw error;
      }
    }
    throw new FindingCasConflictError(projectId, input.clusterFingerprint, MAX_CAS_ATTEMPTS);
  }

  /**
   * One CAS attempt. Returns the persisted Finding on success, or null if the
   * row's revision changed between read and write and the caller should retry.
   */
  private async tryUpsertFindingCas(
    projectId: string,
    input: UpsertFindingInput,
  ): Promise<Finding | null> {
    const clusterMatch = and(
      eq(findings.projectId, projectId),
      eq(findings.clusterFingerprint, input.clusterFingerprint),
    );
    const existingRows = await this.db
      .select({
        id: findings.id,
        fingerprintVersion: findings.fingerprintVersion,
        firstSeenAt: findings.firstSeenAt,
        lastSeenAt: findings.lastSeenAt,
        reviewStatus: findings.reviewStatus,
        reviewedAt: findings.reviewedAt,
        dismissalReason: findings.dismissalReason,
        resolutionStatus: findings.resolutionStatus,
        resolvedAt: findings.resolvedAt,
        regressedAt: findings.regressedAt,
        updateRevision: findings.updateRevision,
      })
      .from(findings)
      .where(clusterMatch)
      .limit(1);

    const existing = existingRows[0];

    if (existing && existing.fingerprintVersion !== input.fingerprintVersion) {
      throw new Error(
        `Finding cluster fingerprint version mismatch for project ${projectId} ` +
          `cluster ${input.clusterFingerprint}: persisted version ` +
          `${existing.fingerprintVersion} vs incoming ${input.fingerprintVersion}. ` +
          `Migrate stored findings across the fingerprint version before writing; ` +
          `the (projectId, clusterFingerprint) unique key is unchanged.`,
      );
    }

    if (!existing) {
      // First-seen: try INSERT. ON CONFLICT DO NOTHING handles the race where
      // another writer inserted the same cluster between our SELECT and INSERT.
      const insertFinding = this.db
        .insert(findings)
        .values({
          projectId,
          id: input.id,
          clusterFingerprint: input.clusterFingerprint,
          fingerprintVersion: input.fingerprintVersion,
          title: input.title,
          summary: input.summary,
          rootCauseSummary: input.rootCauseSummary,
          suggestedFix: input.suggestedFix,
          evidenceJson: input.evidenceRefs,
          confidence: input.confidence,
          metadataJson: input.metadata,
          categoryKey: input.categoryKey,
          admissionSource: input.admissionSource,
          severity: input.severity,
          score: input.score,
          regressionPriority: findingRegressionPriority('unresolved'),
          severityRank: severityRank(input.severity),
          impactCount: 0,
          stage: findingStage(input.categoryKey),
          reviewStatus: 'unreviewed',
          dismissalReason: null,
          resolutionStatus: 'unresolved',
          firstSeenAt: input.detectedAt,
          lastSeenAt: input.detectedAt,
          diagnosticAnchorJson: input.diagnosticAnchor,
          evidenceWindowJson: input.evidenceWindow,
          analysisRevision: input.analysisRevision,
          evidenceSnapshotRevision: input.evidenceSnapshotRevision,
          evidenceThroughMs: input.evidenceThroughMs,
          reviewedAt: null,
          resolvedAt: null,
          regressedAt: null,
          createdAt: input.recordedAt,
          updatedAt: input.recordedAt,
          updateRevision: 0,
        })
        .onConflictDoNothing()
        .returning();
      const firstOccurrence = upsertFindingConversationOccurrence([], input)[0];
      const updateImpact = this.db
        .update(findings)
        .set({
          impactCount: sql<number>`(
            SELECT count(*) FROM ${findingConversations}
            WHERE ${findingConversations.projectId} = ${projectId}
              AND ${findingConversations.findingId} = ${findings.id}
          )`,
        })
        .where(
          and(
            eq(findings.projectId, projectId),
            eq(findings.clusterFingerprint, input.clusterFingerprint),
          ),
        )
        .returning();
      // Batch results are positional. The first slot is the INSERT...RETURNING
      // (empty when ON CONFLICT DO NOTHING lost the race); the last slot is the
      // impact-count UPDATE...RETURNING, which returns the converged row for
      // both winner and loser. Keep them separate so a conflict loser does not
      // emit a second finding.created notification.
      let insertedRows: FindingRow[];
      let impactRows: FindingRow[];
      if (firstOccurrence) {
        const insertOccurrence = this.db
          .insert(findingConversations)
          .select((query) =>
            query
              .select({
                projectId: findings.projectId,
                findingId: findings.id,
                conversationId: sql<string>`${firstOccurrence.conversationId}`.as(
                  'conversation_id',
                ),
                latestTraceId: sql<string | null>`${firstOccurrence.latestTraceId}`.as(
                  'latest_trace_id',
                ),
                detectionTimestampsJson: sql<number[]>`${sql.param(
                  firstOccurrence.detectionTimestamps,
                  findingConversations.detectionTimestampsJson,
                )}`.as('detection_timestamps_json'),
                trimmedDetectionCount: sql<number>`${firstOccurrence.trimmedDetectionCount}`.as(
                  'trimmed_detection_count',
                ),
                lastDetectedAt: sql<number>`${firstOccurrence.detectionTimestamps.at(-1)!}`.as(
                  'last_detected_at',
                ),
              })
              .from(findings)
              .where(
                and(
                  eq(findings.projectId, projectId),
                  eq(findings.clusterFingerprint, input.clusterFingerprint),
                ),
              ),
          )
          .onConflictDoNothing();
        [insertedRows, , impactRows] = await this.db.batch([
          insertFinding,
          insertOccurrence,
          updateImpact,
        ]);
      } else {
        [insertedRows, impactRows] = await this.db.batch([insertFinding, updateImpact]);
      }
      const inserted = impactRows[0];
      if (inserted?.id === input.id) {
        const finding = findingFromRow(
          inserted,
          await this.listFindingOccurrences(projectId, inserted.id),
        );
        // Only the writer whose INSERT returned a row owns the created event.
        // A concurrent conflict loser still returns the converged finding above.
        if (insertedRows.length > 0) {
          await this.notifyChange(projectId, finding, 'created');
        }
        return finding;
      }
      return null;
    }

    const lifecycle = redetectedFindingLifecycle(existing, input.detectedAt);

    const reopensDismissal =
      existing.reviewStatus === 'dismissed' &&
      lifecycle.reviewStatus === 'unreviewed' &&
      existing.dismissalReason !== null;

    const occurrenceWrite = await this.findingOccurrenceWrite(
      projectId,
      existing.id,
      input,
      existing.updateRevision,
    );
    const [, updatedRows] = await this.db.batch([
      occurrenceWrite.query,
      this.db
        .update(findings)
        .set({
          impactCount: occurrenceWrite.isNewConversation
            ? sql`${findings.impactCount} + 1`
            : findings.impactCount,
          fingerprintVersion: input.fingerprintVersion,
          reviewStatus: lifecycle.reviewStatus,
          dismissalReason: lifecycle.dismissalReason,
          resolutionStatus: lifecycle.resolutionStatus,
          regressionPriority: findingRegressionPriority(lifecycle.resolutionStatus),
          resolvedAt: lifecycle.resolvedAt,
          regressedAt: lifecycle.regressedAt,
          updateRevision: existing.updateRevision + 1,
          ...(input.detectedAt >= existing.lastSeenAt
            ? {
                title: input.title,
                summary: input.summary,
                rootCauseSummary: input.rootCauseSummary,
                suggestedFix: input.suggestedFix,
                evidenceJson: input.evidenceRefs,
                confidence: input.confidence,
                metadataJson: input.metadata,
                categoryKey: input.categoryKey,
                admissionSource: input.admissionSource,
                stage: findingStage(input.categoryKey),
                severity: input.severity,
                severityRank: severityRank(input.severity),
                score: input.score,
                diagnosticAnchorJson: input.diagnosticAnchor,
                evidenceWindowJson: input.evidenceWindow,
                analysisRevision: input.analysisRevision,
                evidenceSnapshotRevision: input.evidenceSnapshotRevision,
                evidenceThroughMs: input.evidenceThroughMs,
              }
            : {}),
          firstSeenAt: Math.min(existing.firstSeenAt, input.detectedAt),
          lastSeenAt: Math.max(existing.lastSeenAt, input.detectedAt),
          updatedAt: input.recordedAt,
        })
        .where(and(clusterMatch, eq(findings.updateRevision, existing.updateRevision)))
        .returning(),
    ]);
    const updated = updatedRows[0];
    if (!updated) return null;

    // History write AFTER successful CAS.
    // - If this read detected a dismissal→reopen transition, write the dismissed
    //   history entry anchored at the original dismissal timestamp.
    // - If the row was already reopened in a prior failed attempt (reviewStatus
    //   is unreviewed but reviewedAt still holds a dismissal time), run recovery
    //   to backfill the missing entry.
    // - Normal recurrence on a never-reviewed or confirmed finding skips recovery.
    if (reopensDismissal) {
      await this.ensureReviewHistoryEntry(projectId, existing.id, {
        reviewStatus: 'dismissed',
        dismissalReason: existing.dismissalReason,
        reviewedAt: existing.reviewedAt ?? input.detectedAt,
      });
    } else if (updated.reviewStatus === 'unreviewed' && updated.reviewedAt !== null) {
      // Row was dismissed before (reviewedAt is set) and is now unreviewed.
      // This proves a reopen happened in a prior attempt whose history write
      // failed. Recover the dismissed history entry at the original timestamp.
      await this.recoverMissingReopenHistory(projectId, updated.id, updated.reviewedAt);
    }

    const finding = findingFromRow(
      updated,
      await this.listFindingOccurrences(projectId, updated.id),
    );
    await this.notifyChange(projectId, finding, 'updated');
    return finding;
  }

  private async findingOccurrenceWrite(
    projectId: string,
    findingId: string,
    input: Pick<UpsertFindingInput, 'conversationId' | 'traceId' | 'detectedAt'>,
    expectedRevision: number,
  ) {
    if (input.conversationId === null) {
      return {
        isNewConversation: false,
        query: this.db
          .update(findings)
          .set({ updateRevision: expectedRevision })
          .where(
            and(
              eq(findings.projectId, projectId),
              eq(findings.id, findingId),
              eq(findings.updateRevision, expectedRevision),
            ),
          ),
      };
    }
    const existing = await this.db
      .select()
      .from(findingConversations)
      .where(
        and(
          eq(findingConversations.projectId, projectId),
          eq(findingConversations.findingId, findingId),
          eq(findingConversations.conversationId, input.conversationId),
        ),
      )
      .limit(1)
      .get();
    const occurrence = upsertFindingConversationOccurrence(
      existing ? [occurrenceFromRow(existing)] : [],
      input,
    )[0]!;
    const row = occurrenceToRow(projectId, findingId, occurrence);
    return {
      isNewConversation: !existing,
      query: this.db
        .insert(findingConversations)
        .select((query) =>
          query
            .select({
              projectId: sql<string>`${row.projectId}`.as('project_id'),
              findingId: sql<string>`${row.findingId}`.as('finding_id'),
              conversationId: sql<string>`${row.conversationId}`.as('conversation_id'),
              latestTraceId: sql<string | null>`${row.latestTraceId ?? null}`.as('latest_trace_id'),
              detectionTimestampsJson: sql<number[]>`${sql.param(
                row.detectionTimestampsJson,
                findingConversations.detectionTimestampsJson,
              )}`.as('detection_timestamps_json'),
              trimmedDetectionCount: sql<number>`${row.trimmedDetectionCount}`.as(
                'trimmed_detection_count',
              ),
              lastDetectedAt: sql<number>`${row.lastDetectedAt}`.as('last_detected_at'),
            })
            .from(findings)
            .where(
              and(
                eq(findings.projectId, projectId),
                eq(findings.id, findingId),
                eq(findings.updateRevision, expectedRevision),
              ),
            ),
        )
        .onConflictDoUpdate({
          target: [
            findingConversations.projectId,
            findingConversations.findingId,
            findingConversations.conversationId,
          ],
          set: {
            latestTraceId: occurrence.latestTraceId,
            detectionTimestampsJson: occurrence.detectionTimestamps,
            trimmedDetectionCount: occurrence.trimmedDetectionCount,
            lastDetectedAt: occurrence.detectionTimestamps.at(-1)!,
          },
        }),
    };
  }

  private async listFindingOccurrences(
    projectId: string,
    findingId: string,
  ): Promise<FindingConversationOccurrence[]> {
    const rows = await this.db
      .select()
      .from(findingConversations)
      .where(
        and(
          eq(findingConversations.projectId, projectId),
          eq(findingConversations.findingId, findingId),
        ),
      )
      .orderBy(desc(findingConversations.lastDetectedAt), findingConversations.conversationId)
      .limit(50);
    return rows.map(occurrenceFromRow);
  }

  private async listOccurrencesByFinding(
    projectId: string,
    findingIds: readonly string[],
  ): Promise<Map<string, FindingConversationOccurrence[]>> {
    const result = new Map<string, FindingConversationOccurrence[]>();
    if (findingIds.length === 0) return result;
    const ranked = this.db.$with('ranked_finding_conversations').as(
      this.db
        .select({
          projectId: findingConversations.projectId,
          findingId: findingConversations.findingId,
          conversationId: findingConversations.conversationId,
          latestTraceId: findingConversations.latestTraceId,
          detectionTimestampsJson: findingConversations.detectionTimestampsJson,
          trimmedDetectionCount: findingConversations.trimmedDetectionCount,
          lastDetectedAt: findingConversations.lastDetectedAt,
          rank: sql<number>`row_number() over (
              partition by ${findingConversations.findingId}
              order by ${findingConversations.lastDetectedAt} desc,
                ${findingConversations.conversationId}
            )`.as('occurrence_rank'),
        })
        .from(findingConversations)
        .where(
          and(
            eq(findingConversations.projectId, projectId),
            inArray(findingConversations.findingId, [...findingIds]),
          ),
        ),
    );
    const rows = await this.db
      .with(ranked)
      .select({
        projectId: ranked.projectId,
        findingId: ranked.findingId,
        conversationId: ranked.conversationId,
        latestTraceId: ranked.latestTraceId,
        detectionTimestampsJson: ranked.detectionTimestampsJson,
        trimmedDetectionCount: ranked.trimmedDetectionCount,
        lastDetectedAt: ranked.lastDetectedAt,
      })
      .from(ranked)
      .where(lte(ranked.rank, 50))
      .orderBy(ranked.findingId, desc(ranked.lastDetectedAt), ranked.conversationId);
    for (const row of rows) {
      const occurrences = result.get(row.findingId) ?? [];
      occurrences.push(occurrenceFromRow(row));
      result.set(row.findingId, occurrences);
    }
    return result;
  }

  /**
   * Idempotently ensure a review-history entry exists. Uses a deterministic ID
   * so retries and concurrent writers converge on the same row.
   */
  private async ensureReviewHistoryEntry(
    projectId: string,
    findingId: string,
    entry: {
      reviewStatus: FindingReviewStatus;
      dismissalReason: FindingDismissalReason | null;
      reviewedAt: number;
    },
  ): Promise<void> {
    const id = hashFindingReviewHistoryId({
      projectId,
      findingId,
      reviewedAtMs: entry.reviewedAt,
    });
    await this.db
      .insert(findingReviewHistory)
      .values({
        projectId,
        id,
        findingId,
        reviewStatus: entry.reviewStatus,
        dismissalReason: entry.dismissalReason,
        note: null,
        reviewedAt: entry.reviewedAt,
      })
      .onConflictDoNothing();
  }

  /**
   * Recovery: if a finding was dismissed and then reopened in a prior attempt
   * whose history INSERT failed, the row now shows reviewStatus=unreviewed but
   * reviewedAt still holds the old dismissal time. Check whether a dismissed
   * history entry exists at that timestamp; if not, reconstruct it from the
   * most recent dismissed entry and write idempotently.
   */
  private async recoverMissingReopenHistory(
    projectId: string,
    findingId: string,
    reviewedAt: number | null,
  ): Promise<void> {
    if (reviewedAt === null) return;
    // Only meaningful if the row is currently unreviewed (was reopened).
    // We can't tell from the row alone, so query history: if a dismissed entry
    // already exists at this timestamp, nothing to do.
    const existing = await this.db
      .select()
      .from(findingReviewHistory)
      .where(
        and(
          eq(findingReviewHistory.projectId, projectId),
          eq(findingReviewHistory.findingId, findingId),
          eq(findingReviewHistory.reviewStatus, 'dismissed'),
          eq(findingReviewHistory.reviewedAt, reviewedAt),
        ),
      )
      .limit(1);
    if (existing[0]) return;

    // Reconstruct from the most recent dismissed history entry.
    const recent = await this.db
      .select()
      .from(findingReviewHistory)
      .where(
        and(
          eq(findingReviewHistory.projectId, projectId),
          eq(findingReviewHistory.findingId, findingId),
          eq(findingReviewHistory.reviewStatus, 'dismissed'),
        ),
      )
      .orderBy(desc(findingReviewHistory.reviewedAt))
      .limit(1);
    const source = recent[0];
    if (!source) return;
    await this.ensureReviewHistoryEntry(projectId, findingId, {
      reviewStatus: 'dismissed',
      dismissalReason: source.dismissalReason,
      reviewedAt,
    });
  }

  async getFinding(projectId: string, findingId: string): Promise<Finding | null> {
    const rows = await this.db
      .select()
      .from(findings)
      .where(and(eq(findings.projectId, projectId), eq(findings.id, findingId)))
      .limit(1);
    if (!rows[0]) return null;
    return findingFromRow(rows[0], await this.listFindingOccurrences(projectId, rows[0].id));
  }

  async listFindings(projectId: string, options: FindingListOptions = {}): Promise<FindingPage> {
    const limit = normalizeLimit(options.limit);
    const conditions = buildFindingConditions(projectId, options);
    if (options.cursor) conditions.push(findingCursorCondition(options.cursor));

    const rows = await this.db
      .select({
        id: findings.id,
        title: findings.title,
        summary: findings.summary,
        confidence: findings.confidence,
        categoryKey: findings.categoryKey,
        admissionSource: findings.admissionSource,
        rootCauseSummary: findings.rootCauseSummary,
        suggestedFix: findings.suggestedFix,
        severity: findings.severity,
        reviewStatus: findings.reviewStatus,
        dismissalReason: findings.dismissalReason,
        resolutionStatus: findings.resolutionStatus,
        clusterFingerprint: findings.clusterFingerprint,
        fingerprintVersion: findings.fingerprintVersion,
        score: findings.score,
        regressionPriority: findings.regressionPriority,
        severityRank: findings.severityRank,
        impactCount: findings.impactCount,
        firstSeenAt: findings.firstSeenAt,
        lastSeenAt: findings.lastSeenAt,
        analysisRevision: findings.analysisRevision,
        reviewedAt: findings.reviewedAt,
        resolvedAt: findings.resolvedAt,
        regressedAt: findings.regressedAt,
        createdAt: findings.createdAt,
        updatedAt: findings.updatedAt,
      })
      .from(findings)
      .where(and(...conditions))
      .orderBy(
        desc(findings.regressionPriority),
        desc(findings.severityRank),
        desc(findings.impactCount),
        desc(findings.lastSeenAt),
        desc(findings.id),
      )
      .limit(limit + 1);
    const pageRows = rows.slice(0, limit);
    const last = pageRows.at(-1);
    const occurrencesByFinding = await this.listOccurrencesByFinding(
      projectId,
      pageRows.map((row) => row.id),
    );
    return {
      items: pageRows.map((row) =>
        findingListItemFromRow(row, occurrencesByFinding.get(row.id) ?? []),
      ),
      limit,
      nextCursor:
        rows.length > limit && last
          ? {
              regressionPriority: last.regressionPriority,
              severityRank: last.severityRank,
              impactCount: last.impactCount,
              lastSeenAt: last.lastSeenAt,
              id: last.id,
            }
          : null,
    };
  }

  async getFindingFilterCounts(
    projectId: string,
    filters: FindingFilters = {},
  ): Promise<FindingFilterCounts> {
    // Each facet counts the result set with every other facet applied, so an
    // option's count is what selecting it would show.
    const {
      queue: _queue,
      severities: _severities,
      stages: _stages,
      trackers: _trackers,
      ...base
    } = filters;
    const facetConditions = (omit: 'queue' | 'severities' | 'stages' | 'trackers') =>
      buildFindingConditions(projectId, {
        ...base,
        ...(omit === 'queue' ? {} : { queue: filters.queue }),
        ...(omit === 'severities' ? {} : { severities: filters.severities }),
        ...(omit === 'stages' ? {} : { stages: filters.stages }),
        ...(omit === 'trackers' ? {} : { trackers: filters.trackers }),
      });
    const tracker = findingTrackerSql();
    const repairState = findingRepairStateSql();
    const [queueCountRows, severityCountRows, stageCountRows, trackerCountRows] = await Promise.all(
      [
        this.db
          .select({
            reviewStatus: findings.reviewStatus,
            resolutionStatus: findings.resolutionStatus,
            count: sql<number>`count(*)`,
          })
          .from(findings)
          .where(and(...facetConditions('queue')))
          .groupBy(findings.reviewStatus, findings.resolutionStatus),
        this.db
          .select({ severity: findings.severity, count: sql<number>`count(*)` })
          .from(findings)
          .where(and(...facetConditions('severities')))
          .groupBy(findings.severity),
        this.db
          .select({ stage: findings.stage, count: sql<number>`count(*)` })
          .from(findings)
          .where(and(...facetConditions('stages')))
          .groupBy(findings.stage),
        this.db
          .select({
            tracker: tracker.as('tracker'),
            repairState: repairState.as('repair_state'),
            count: sql<number>`count(*)`,
          })
          .from(findings)
          .where(and(...facetConditions('trackers')))
          .groupBy(sql`tracker`, sql`repair_state`),
      ],
    );

    const counts: FindingFilterCounts = {
      byQueue: { all: 0, active: 0, resolved: 0, ignored: 0 },
      bySeverity: {},
      byStage: {},
      byTracker: {},
    };
    for (const row of queueCountRows) {
      const count = Number(row.count ?? 0);
      counts.byQueue.all += count;
      if (row.reviewStatus === 'dismissed') counts.byQueue.ignored += count;
      else if (row.resolutionStatus === 'resolved') counts.byQueue.resolved += count;
      else counts.byQueue.active += count;
    }
    for (const row of severityCountRows) {
      counts.bySeverity[row.severity] = Number(row.count ?? 0);
    }
    for (const row of stageCountRows) {
      if (row.stage) {
        counts.byStage[row.stage] = Number(row.count ?? 0);
      }
    }
    for (const row of trackerCountRows) {
      const key = row.tracker as FindingTracker;
      const count = Number(row.count ?? 0);
      const bucket: FindingTrackerCounts = (counts.byTracker[key] ??= {
        total: 0,
        inProgress: 0,
        toVerify: 0,
        failing: 0,
      });
      bucket.total += count;
      if (row.repairState === 'failing') bucket.failing += count;
      else if (row.repairState === 'to_verify') bucket.toVerify += count;
      else if (row.repairState === 'in_progress') bucket.inProgress += count;
    }
    return counts;
  }

  async getFindingStats(projectId: string, options: GetFindingStatsOptions): Promise<FindingStats> {
    const bucketMs = normalizeFindingStatsBucketMs(options.bucketMs);
    const { startMs, endMs } = options.range;
    const conditions = buildFindingConditions(projectId, {
      queue: options.queue,
      reviewStatus: options.reviewStatus,
      resolutionStatus: options.resolutionStatus,
      severities: options.severities,
      stages: options.stages,
      trackers: options.trackers,
      searchText: options.searchText,
      minScore: options.minScore,
      lastSeenAfter: startMs,
      lastSeenBefore: endMs,
    });
    const bucketStart = sql`cast(${startMs} + floor((${findings.lastSeenAt} - ${startMs}) / ${bucketMs}) * ${bucketMs} as integer)`;
    const highSeverityLiteral = sql.join(
      HIGH_FINDING_SEVERITIES.map((severity) => sql`${severity}`),
      sql`, `,
    );
    const rows = await this.db
      .select({
        bucketStartMs: bucketStart.as('bucket_start_ms'),
        findingCount: sql`count(*)`.as('finding_count'),
        highSeverityCount:
          sql`sum(CASE WHEN ${findings.severity} IN (${highSeverityLiteral}) THEN 1 ELSE 0 END)`.as(
            'high_severity_count',
          ),
      })
      .from(findings)
      .where(and(...conditions))
      .groupBy(bucketStart)
      .orderBy(bucketStart);
    return {
      startMs,
      endMs,
      bucketMs,
      buckets: rows.map((row) => ({
        bucketStartMs: Number(row.bucketStartMs),
        findingCount: Number(row.findingCount ?? 0),
        highSeverityCount: Number(row.highSeverityCount ?? 0),
      })),
    };
  }

  async updateFinding(
    projectId: string,
    findingId: string,
    input: UpdateFindingInput,
  ): Promise<Finding | null> {
    if (input.metadata !== undefined) assertJsonByteSize(input.metadata, 'Finding metadata');
    for (let attempt = 1; attempt <= MAX_CAS_ATTEMPTS; attempt += 1) {
      const result = await this.tryUpdateFindingCas(projectId, findingId, input);
      if (result !== 'conflict') {
        if (result) await this.notifyChange(projectId, result, 'updated');
        return result;
      }
    }
    throw new FindingCasConflictError(projectId, findingId, MAX_CAS_ATTEMPTS);
  }

  private async tryUpdateFindingCas(
    projectId: string,
    findingId: string,
    input: UpdateFindingInput,
  ): Promise<Finding | 'conflict' | null> {
    const currentRows = await this.db
      .select({
        reviewStatus: findings.reviewStatus,
        dismissalReason: findings.dismissalReason,
        reviewedAt: findings.reviewedAt,
        updateRevision: findings.updateRevision,
      })
      .from(findings)
      .where(and(eq(findings.projectId, projectId), eq(findings.id, findingId)))
      .limit(1);
    const current = currentRows[0];
    if (!current) return null;

    const reviewStatusChanging =
      input.reviewStatus !== undefined && input.reviewStatus !== current.reviewStatus;
    const dismissalReasonChanging =
      input.dismissalReason !== undefined && input.dismissalReason !== current.dismissalReason;

    const rows = await this.db
      .update(findings)
      .set({
        ...findingPatch(input, current),
        updateRevision: current.updateRevision + 1,
      })
      .where(
        and(
          eq(findings.projectId, projectId),
          eq(findings.id, findingId),
          eq(findings.updateRevision, current.updateRevision),
        ),
      )
      .returning();
    const row = rows[0];
    if (!row) return 'conflict';

    // History write AFTER successful CAS.
    // - On first attempt: reviewStatusChanging is true; write at row.reviewedAt
    //   (the fresh transition timestamp from findingPatch).
    // - On caller retry (CAS already applied, history INSERT failed previously):
    //   values match, reviewStatusChanging is false. Use current.reviewedAt —
    //   the timestamp the first successful CAS persisted — so the deterministic
    //   ID matches what the first attempt would have written.
    if (reviewStatusChanging || dismissalReasonChanging) {
      await this.ensureReviewHistoryEntry(projectId, findingId, {
        reviewStatus: row.reviewStatus,
        dismissalReason: row.dismissalReason,
        reviewedAt: row.reviewedAt ?? Date.now(),
      });
    } else if (input.reviewStatus !== undefined || input.dismissalReason !== undefined) {
      if (current.reviewedAt !== null) {
        await this.ensureReviewHistoryEntry(projectId, findingId, {
          reviewStatus: row.reviewStatus,
          dismissalReason: row.dismissalReason,
          reviewedAt: current.reviewedAt,
        });
      }
    }

    return findingFromRow(row, await this.listFindingOccurrences(projectId, row.id));
  }

  private async replaceObservationRelations(
    projectId: string,
    input: {
      conversationId: string;
      analysisRevision: string;
      relations: readonly {
        rootFindingId: string;
        symptomFindingId: string;
        rootObservationFingerprint: string;
        symptomObservationFingerprint: string;
        confidence: number;
      }[];
    },
  ): Promise<void> {
    const deleteQuery = this.db
      .delete(findingObservationRelations)
      .where(
        and(
          eq(findingObservationRelations.projectId, projectId),
          eq(findingObservationRelations.conversationId, input.conversationId),
          eq(findingObservationRelations.analysisRevision, input.analysisRevision),
        ),
      );

    if (input.relations.length === 0) {
      await this.db.batch([deleteQuery]);
      return;
    }
    const now = Date.now();
    const insertQuery = this.db.insert(findingObservationRelations).values(
      input.relations.map((relation) => ({
        projectId,
        id: hashFindingCausalRelationId({
          projectId,
          conversationId: input.conversationId,
          analysisRevision: input.analysisRevision,
          rootObservationFingerprint: relation.rootObservationFingerprint,
          symptomObservationFingerprint: relation.symptomObservationFingerprint,
        }),
        conversationId: input.conversationId,
        analysisRevision: input.analysisRevision,
        rootFindingId: relation.rootFindingId,
        symptomFindingId: relation.symptomFindingId,
        rootObservationFingerprint: relation.rootObservationFingerprint,
        symptomObservationFingerprint: relation.symptomObservationFingerprint,
        confidence: relation.confidence,
        createdAt: now,
      })),
    );
    await this.db.batch([deleteQuery, insertQuery]);
  }

  async listCurrentCausalRelations(
    projectId: string,
    findingIds: readonly string[],
  ): Promise<FindingObservationRelation[]> {
    const ids = [...new Set(findingIds)];
    if (ids.length === 0) return [];

    const rows = await this.db
      .select({
        conversationId: findingObservationRelations.conversationId,
        analysisRevision: findingObservationRelations.analysisRevision,
        rootFindingId: findingObservationRelations.rootFindingId,
        symptomFindingId: findingObservationRelations.symptomFindingId,
        rootObservationFingerprint: findingObservationRelations.rootObservationFingerprint,
        symptomObservationFingerprint: findingObservationRelations.symptomObservationFingerprint,
        confidence: findingObservationRelations.confidence,
      })
      .from(findingObservationRelations)
      .innerJoin(
        rootFinding,
        and(
          eq(rootFinding.projectId, findingObservationRelations.projectId),
          eq(rootFinding.id, findingObservationRelations.rootFindingId),
          eq(rootFinding.analysisRevision, findingObservationRelations.analysisRevision),
        ),
      )
      .innerJoin(
        symptomFinding,
        and(
          eq(symptomFinding.projectId, findingObservationRelations.projectId),
          eq(symptomFinding.id, findingObservationRelations.symptomFindingId),
          eq(symptomFinding.analysisRevision, findingObservationRelations.analysisRevision),
        ),
      )
      .where(
        and(
          eq(findingObservationRelations.projectId, projectId),
          or(
            inArray(findingObservationRelations.rootFindingId, ids),
            inArray(findingObservationRelations.symptomFindingId, ids),
          )!,
        ),
      );

    return rows;
  }

  async appendReviewHistory(
    projectId: string,
    findingId: string,
    entry: Omit<FindingReviewHistoryEntry, 'id' | 'findingId'>,
  ): Promise<FindingReviewHistoryEntry> {
    const row = await this.db
      .insert(findingReviewHistory)
      .values({
        projectId,
        id: hashFindingReviewHistoryId({
          projectId,
          findingId,
          reviewedAtMs: entry.reviewedAt,
        }),
        findingId,
        ...entry,
      })
      .returning();
    const inserted = row[0];
    if (!inserted) throw new Error('Review history entry was not materialized');
    return {
      id: inserted.id,
      findingId: inserted.findingId,
      reviewStatus: inserted.reviewStatus,
      dismissalReason: inserted.dismissalReason,
      note: inserted.note,
      reviewedAt: inserted.reviewedAt,
    };
  }

  async getReviewHistory(
    projectId: string,
    findingId: string,
  ): Promise<FindingReviewHistoryEntry[]> {
    const rows = await this.db
      .select()
      .from(findingReviewHistory)
      .where(
        and(
          eq(findingReviewHistory.projectId, projectId),
          eq(findingReviewHistory.findingId, findingId),
        ),
      )
      .orderBy(findingReviewHistory.reviewedAt, findingReviewHistory.id);
    return rows.map((row) => ({
      id: row.id,
      findingId: row.findingId,
      reviewStatus: row.reviewStatus,
      dismissalReason: row.dismissalReason,
      note: row.note,
      reviewedAt: row.reviewedAt,
    }));
  }
}

interface FindingLifecycle {
  reviewStatus: FindingReviewStatus;
  dismissalReason: FindingDismissalReason | null;
  resolutionStatus: FindingResolutionStatus;
  resolvedAt: number | null;
  regressedAt: number | null;
}

function redetectedFindingLifecycle(
  current: FindingLifecycle & { reviewedAt: number | null },
  detectedAt: number,
): FindingLifecycle {
  const reopensDismissal =
    current.reviewStatus === 'dismissed' &&
    (current.reviewedAt === null || detectedAt > current.reviewedAt);
  if (reopensDismissal) {
    return {
      reviewStatus: 'unreviewed',
      dismissalReason: null,
      resolutionStatus: 'unresolved',
      resolvedAt: null,
      regressedAt: current.regressedAt,
    };
  }

  const regresses =
    current.resolutionStatus === 'resolved' &&
    current.resolvedAt !== null &&
    detectedAt > current.resolvedAt;
  if (regresses) {
    return {
      reviewStatus: current.reviewStatus,
      dismissalReason: current.dismissalReason,
      resolutionStatus: 'regressed',
      resolvedAt: null,
      regressedAt: detectedAt,
    };
  }

  return {
    reviewStatus: current.reviewStatus,
    dismissalReason: current.dismissalReason,
    resolutionStatus: current.resolutionStatus,
    resolvedAt: current.resolvedAt,
    regressedAt: current.regressedAt,
  };
}

function findingCursorCondition(cursor: FindingListCursor): SQL {
  return or(
    lt(findings.regressionPriority, cursor.regressionPriority),
    and(
      eq(findings.regressionPriority, cursor.regressionPriority),
      lt(findings.severityRank, cursor.severityRank),
    ),
    and(
      eq(findings.regressionPriority, cursor.regressionPriority),
      eq(findings.severityRank, cursor.severityRank),
      lt(findings.impactCount, cursor.impactCount),
    ),
    and(
      eq(findings.regressionPriority, cursor.regressionPriority),
      eq(findings.severityRank, cursor.severityRank),
      eq(findings.impactCount, cursor.impactCount),
      lt(findings.lastSeenAt, cursor.lastSeenAt),
    ),
    and(
      eq(findings.regressionPriority, cursor.regressionPriority),
      eq(findings.severityRank, cursor.severityRank),
      eq(findings.impactCount, cursor.impactCount),
      eq(findings.lastSeenAt, cursor.lastSeenAt),
      lt(findings.id, cursor.id),
    ),
  )!;
}

function buildFindingConditions(projectId: string, options: FindingFilters): SQL[] {
  const conditions: SQL[] = [eq(findings.projectId, projectId)];
  if (options.queue === 'active') {
    conditions.push(
      ne(findings.reviewStatus, 'dismissed'),
      ne(findings.resolutionStatus, 'resolved'),
    );
  } else if (options.queue === 'resolved') {
    conditions.push(
      ne(findings.reviewStatus, 'dismissed'),
      eq(findings.resolutionStatus, 'resolved'),
    );
  } else if (options.queue === 'ignored') {
    conditions.push(eq(findings.reviewStatus, 'dismissed'));
  }
  if (options.reviewStatus) conditions.push(eq(findings.reviewStatus, options.reviewStatus));
  if (options.resolutionStatus) {
    conditions.push(eq(findings.resolutionStatus, options.resolutionStatus));
  }
  if (options.severities?.length) conditions.push(inArray(findings.severity, options.severities));
  if (options.stages?.length) {
    conditions.push(inArray(findings.stage, options.stages));
  }
  if (options.trackers?.length) {
    conditions.push(inArray(findingTrackerSql(), options.trackers));
  }
  const normalizedSearchText = options.searchText?.trim().toLocaleLowerCase();
  if (normalizedSearchText) {
    const pattern = `%${escapeSqlLikePattern(normalizedSearchText)}%`;
    conditions.push(
      or(
        sql`lower(${findings.title}) like ${pattern} escape '\\'`,
        sql`lower(coalesce(${findings.summary}, '')) like ${pattern} escape '\\'`,
        sql`lower(coalesce(${findings.rootCauseSummary}, '')) like ${pattern} escape '\\'`,
        sql`lower(coalesce(${findings.suggestedFix}, '')) like ${pattern} escape '\\'`,
      )!,
    );
  }
  if (options.minScore !== undefined) conditions.push(gte(findings.score, options.minScore));
  if (options.minConfidence !== undefined) {
    conditions.push(gte(findings.confidence, options.minConfidence));
  }
  if (options.lastSeenAfter !== undefined) {
    conditions.push(gte(findings.lastSeenAt, options.lastSeenAfter));
  }
  if (options.lastSeenBefore !== undefined) {
    conditions.push(lt(findings.lastSeenAt, options.lastSeenBefore));
  }
  return conditions;
}

/**
 * Correlated lookups against a Finding's repair rows. Column references are
 * written fully qualified because Drizzle renders bare column names inside
 * `sql` templates, which would bind to the inner table and break correlation.
 * Both lookups hit partial unique indexes, so each returns at most one row.
 */
function primaryWorkItemColumn(column: 'provider' | 'status' | 'sync_status'): SQL {
  return sql`(select fwi.${sql.identifier(column)} from ${findingWorkItems} fwi
    where fwi.project_id = ${findings}.project_id
      and fwi.finding_id = ${findings}.id
      and fwi.is_primary = 1)`;
}

function currentHandoffColumn(column: 'provider' | 'status'): SQL {
  return sql`(select fh.${sql.identifier(column)} from ${findingHandoffs} fh
    where fh.project_id = ${findings}.project_id
      and fh.finding_id = ${findings}.id
      and fh.is_current = 1)`;
}

/**
 * Tracker that owns a Finding's repair: the primary work item's provider, else
 * the current handoff's provider (pending or failed creation), else `none`.
 */
function findingTrackerSql(): SQL<FindingTracker> {
  return sql<FindingTracker>`coalesce(${primaryWorkItemColumn('provider')}, ${currentHandoffColumn('provider')}, 'none')`;
}

/**
 * Repair bucket of an open Finding, mirroring the Workbench lifecycle stage:
 * failing (handoff creation failed or tracker sync error) > to_verify (fix
 * reported done) > in_progress (handoff pending or work item open). Resolved
 * and ignored Findings are `closed`; open Findings with nothing in flight
 * (never handed off, or the work item was canceled) are `idle`.
 */
function findingRepairStateSql(): SQL<string> {
  const handoffStatus = currentHandoffColumn('status');
  const workItemStatus = primaryWorkItemColumn('status');
  const workItemSyncStatus = primaryWorkItemColumn('sync_status');
  return sql<string>`case
    when ${findings.reviewStatus} = 'dismissed' or ${findings.resolutionStatus} = 'resolved'
      then 'closed'
    when ${handoffStatus} = 'failed' or ${workItemSyncStatus} = 'error' then 'failing'
    when ${findings.resolutionStatus} = 'awaiting_verification' or ${workItemStatus} = 'done'
      then 'to_verify'
    when ${handoffStatus} = 'pending' or ${workItemStatus} in ('todo', 'doing', 'unknown')
      then 'in_progress'
    else 'idle'
  end`;
}

function escapeSqlLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

function findingPatch(
  input: UpdateFindingInput,
  current: { reviewStatus: FindingReviewStatus; dismissalReason: FindingDismissalReason | null },
): Partial<typeof findings.$inferInsert> {
  const updatedAt = Date.now();
  const resolutionStatus =
    input.reviewStatus === 'dismissed' ? ('unresolved' as const) : input.resolutionStatus;
  const reviewStatusChanging =
    input.reviewStatus !== undefined && input.reviewStatus !== current.reviewStatus;
  return {
    ...(reviewStatusChanging
      ? { reviewStatus: input.reviewStatus!, reviewedAt: updatedAt }
      : input.reviewStatus !== undefined
        ? { reviewStatus: input.reviewStatus }
        : {}),
    ...(input.dismissalReason !== undefined ? { dismissalReason: input.dismissalReason } : {}),
    ...(input.reviewStatus !== undefined && input.reviewStatus !== 'dismissed'
      ? { dismissalReason: null }
      : {}),
    ...(resolutionStatus !== undefined
      ? { resolutionStatus, regressionPriority: findingRegressionPriority(resolutionStatus) }
      : {}),
    ...(input.regressedAt !== undefined
      ? { regressedAt: input.regressedAt }
      : input.resolutionStatus === 'regressed'
        ? { regressedAt: updatedAt }
        : {}),
    ...(input.reviewStatus === 'dismissed' ? { resolvedAt: null, regressedAt: null } : {}),
    ...(input.severity !== undefined
      ? { severity: input.severity, severityRank: severityRank(input.severity) }
      : {}),
    ...(input.score !== undefined ? { score: input.score } : {}),
    ...(input.metadata !== undefined ? { metadataJson: input.metadata } : {}),
    ...(input.categoryKey !== undefined
      ? {
          categoryKey: assertValidCategoryKey(input.categoryKey),
          stage: findingStage(input.categoryKey),
        }
      : {}),
    ...(input.admissionSource !== undefined
      ? { admissionSource: assertValidAdmissionSource(input.admissionSource) }
      : {}),
    ...(input.reviewStatus !== 'dismissed' && input.resolvedAt !== undefined
      ? { resolvedAt: input.resolvedAt }
      : {}),
    updatedAt,
  };
}

function findingListItemFromRow(
  row: Pick<
    FindingRow,
    | 'id'
    | 'title'
    | 'summary'
    | 'confidence'
    | 'categoryKey'
    | 'admissionSource'
    | 'rootCauseSummary'
    | 'suggestedFix'
    | 'severity'
    | 'reviewStatus'
    | 'dismissalReason'
    | 'resolutionStatus'
    | 'clusterFingerprint'
    | 'fingerprintVersion'
    | 'score'
    | 'firstSeenAt'
    | 'lastSeenAt'
    | 'analysisRevision'
    | 'reviewedAt'
    | 'resolvedAt'
    | 'regressedAt'
    | 'createdAt'
    | 'updatedAt'
  >,
  conversationOccurrences: FindingConversationOccurrence[],
): FindingListItem {
  return {
    id: row.id,
    title: row.title,
    summary: row.summary,
    confidence: row.confidence,
    categoryKey: row.categoryKey,
    admissionSource: row.admissionSource,
    rootCauseSummary: row.rootCauseSummary,
    suggestedFix: row.suggestedFix,
    severity: row.severity,
    reviewStatus: row.reviewStatus,
    dismissalReason: row.dismissalReason,
    resolutionStatus: row.resolutionStatus,
    clusterFingerprint: row.clusterFingerprint,
    fingerprintVersion: row.fingerprintVersion,
    score: row.score,
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
    conversationOccurrences,
    analysisRevision: row.analysisRevision,
    reviewedAt: row.reviewedAt,
    resolvedAt: row.resolvedAt,
    regressedAt: row.regressedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function findingFromRow(
  row: FindingRow,
  conversationOccurrences: FindingConversationOccurrence[],
): Finding {
  return {
    id: row.id,
    title: row.title,
    summary: row.summary,
    evidenceRefs: row.evidenceJson,
    confidence: row.confidence,
    metadata: row.metadataJson,
    categoryKey: row.categoryKey,
    admissionSource: row.admissionSource,
    rootCauseSummary: row.rootCauseSummary,
    suggestedFix: row.suggestedFix,
    severity: row.severity,
    reviewStatus: row.reviewStatus,
    dismissalReason: row.dismissalReason,
    resolutionStatus: row.resolutionStatus,
    clusterFingerprint: row.clusterFingerprint,
    fingerprintVersion: row.fingerprintVersion,
    score: row.score,
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
    conversationOccurrences,
    diagnosticAnchor: row.diagnosticAnchorJson,
    evidenceWindow: row.evidenceWindowJson,
    analysisRevision: row.analysisRevision,
    evidenceSnapshotRevision: row.evidenceSnapshotRevision,
    evidenceThroughMs: row.evidenceThroughMs,
    reviewedAt: row.reviewedAt,
    resolvedAt: row.resolvedAt,
    regressedAt: row.regressedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function occurrenceFromRow(row: FindingConversationRow): FindingConversationOccurrence {
  return {
    conversationId: row.conversationId,
    latestTraceId: row.latestTraceId,
    detectionTimestamps: row.detectionTimestampsJson,
    trimmedDetectionCount: row.trimmedDetectionCount,
  };
}

function occurrenceToRow(
  projectId: string,
  findingId: string,
  occurrence: FindingConversationOccurrence,
): typeof findingConversations.$inferInsert {
  return {
    projectId,
    findingId,
    conversationId: occurrence.conversationId,
    latestTraceId: occurrence.latestTraceId,
    detectionTimestampsJson: occurrence.detectionTimestamps,
    trimmedDetectionCount: occurrence.trimmedDetectionCount,
    lastDetectedAt: occurrence.detectionTimestamps.at(-1)!,
  };
}

function isSqliteBusy(error: unknown): boolean {
  return (
    error instanceof Error &&
    ('code' in error ? String(error.code) === 'SQLITE_BUSY' : error.message.includes('SQLITE_BUSY'))
  );
}

function waitForCasRetry(attempt: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, attempt * 5));
}

function assertValidCategoryKey(categoryKey: string): string {
  if (!categoryKey || !BUILTIN_FINDING_TYPE_SET.has(categoryKey)) {
    throw new Error(`Invalid finding categoryKey: ${JSON.stringify(categoryKey)}`);
  }
  return categoryKey;
}

function assertValidAdmissionSource(admissionSource: string): 'deterministic' | 'model' {
  if (admissionSource !== 'deterministic' && admissionSource !== 'model') {
    throw new Error(`Invalid finding admissionSource: ${JSON.stringify(admissionSource)}`);
  }
  return admissionSource;
}

function normalizeLimit(limit: number | undefined): number {
  return Math.max(1, Math.min(Math.floor(limit ?? 100), 500));
}
