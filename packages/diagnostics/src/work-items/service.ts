import { createDiagnosticsId } from '../identities/generated.js';
import type { EvidenceLocation } from '@provon/observability/evidence/reference';
import { handoffIsRetryable } from './policies.js';
import type {
  ExternalFindingWorkItemSnapshot,
  FindingHandoff,
  FindingHandoffRequest,
  FindingWorkItem,
  FindingWorkItemAdapter,
  FindingWorkItemProvider,
} from './types.js';
import type { FindingWorkItemStore } from './store.js';
import type { Finding } from '../findings/finding.js';
import type { FindingStore } from '../findings/store.js';

export const FINDING_HANDOFF_CLAIM_TTL_MS = 5 * 60 * 1000;
export const FINDING_WORK_ITEM_LABELS = ['provon-repair'] as const;

export class FindingHandoffError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'FINDING_NOT_FOUND'
      | 'FINDING_DISMISSED'
      | 'HANDOFF_ALREADY_EXISTS'
      | 'HANDOFF_NOT_FOUND'
      | 'HANDOFF_NOT_CURRENT'
      | 'HANDOFF_NOT_RETRYABLE'
      | 'HANDOFF_IN_PROGRESS'
      | 'WORK_ITEM_NOT_FOUND'
      | 'WORK_ITEM_NOT_CURRENT'
      | 'PROVIDER_UNAVAILABLE',
  ) {
    super(message);
    this.name = 'FindingHandoffError';
  }
}

export interface CreateFindingHandoffCommand {
  provider: FindingWorkItemProvider;
  destination?: Record<string, string>;
}

/** Creates external work items from Findings while keeping creation state separate from work-item state. */
export class FindingHandoffService {
  constructor(
    private readonly findingStore: FindingStore,
    private readonly workItemStore: FindingWorkItemStore,
    private readonly providerAdapters: readonly FindingWorkItemAdapter[],
    private readonly clock: () => number = Date.now,
    private readonly handoffIdFactory: () => string = () => createDiagnosticsId('dgho'),
    private readonly workItemIdFactory: () => string = () => createDiagnosticsId('dgwi'),
    private readonly claimTokenFactory: () => string = () => createDiagnosticsId('dgct'),
  ) {}

  async start(
    projectId: string,
    findingId: string,
    command: CreateFindingHandoffCommand,
  ): Promise<FindingWorkItem> {
    const finding = await this.requireHandoffFinding(projectId, findingId);
    const [currentHandoff, currentWorkItem] = await Promise.all([
      this.workItemStore.getCurrentHandoffForFinding(projectId, findingId),
      this.workItemStore.getPrimaryForFinding(projectId, findingId),
    ]);
    if (currentHandoff || currentWorkItem) {
      throw new FindingHandoffError(
        `Finding ${findingId} already has an active repair handoff.`,
        'HANDOFF_ALREADY_EXISTS',
      );
    }
    const handoff = await this.createHandoff(projectId, findingId, command, null);
    return this.materialize(projectId, finding, handoff);
  }

  async retry(projectId: string, findingId: string, handoffId: string): Promise<FindingWorkItem> {
    const finding = await this.requireHandoffFinding(projectId, findingId);
    const handoff = await this.requireCurrentHandoff(projectId, findingId, handoffId);
    if (!handoffIsRetryable(handoff)) {
      throw new FindingHandoffError(
        `Finding handoff ${handoffId} is not a failed creation attempt.`,
        'HANDOFF_NOT_RETRYABLE',
      );
    }
    return this.materialize(projectId, finding, handoff);
  }

  async replace(
    projectId: string,
    findingId: string,
    workItemId: string,
    command: CreateFindingHandoffCommand,
  ): Promise<FindingWorkItem> {
    const finding = await this.requireHandoffFinding(projectId, findingId);
    await this.requireCurrentWorkItem(projectId, findingId, workItemId);
    const currentHandoff = await this.workItemStore.getCurrentHandoffForFinding(
      projectId,
      findingId,
    );
    if (currentHandoff?.status !== 'completed') {
      throw new FindingHandoffError(
        `Finding ${findingId} already has an active repair handoff.`,
        'HANDOFF_ALREADY_EXISTS',
      );
    }
    const handoff = await this.createHandoff(projectId, findingId, command, workItemId);
    return this.materialize(projectId, finding, handoff);
  }

  async abandon(projectId: string, findingId: string, handoffId: string): Promise<FindingHandoff> {
    const handoff = await this.requireCurrentHandoff(projectId, findingId, handoffId);
    if (handoff.status === 'completed') {
      throw new FindingHandoffError(
        `Completed handoff ${handoffId} cannot be abandoned.`,
        'HANDOFF_NOT_CURRENT',
      );
    }
    const abandoned = await this.workItemStore.abandonHandoff(projectId, handoff.id, {
      abandonedAt: this.clock(),
    });
    if (!abandoned) {
      throw new FindingHandoffError(
        `Finding handoff ${handoffId} is no longer current.`,
        'HANDOFF_NOT_CURRENT',
      );
    }
    return abandoned;
  }

  private async createHandoff(
    projectId: string,
    findingId: string,
    command: CreateFindingHandoffCommand,
    replacesWorkItemId: string | null,
  ): Promise<FindingHandoff> {
    const result = await this.workItemStore.createHandoff(projectId, {
      id: this.handoffIdFactory(),
      findingId,
      provider: command.provider,
      destination: normalizedDestination(command.destination),
      replacesWorkItemId,
      createdAt: this.clock(),
    });
    if (!result.created) {
      throw new FindingHandoffError(
        `Finding ${findingId} already has repair handoff ${result.handoff.id}.`,
        'HANDOFF_ALREADY_EXISTS',
      );
    }
    return result.handoff;
  }

  private async materialize(
    projectId: string,
    finding: Finding,
    handoff: FindingHandoff,
  ): Promise<FindingWorkItem> {
    const request = {
      handoffId: handoff.id,
      destination: handoff.destination,
      title: workItemTitle(finding),
      body: buildWorkItemBody(finding),
      labels: FINDING_WORK_ITEM_LABELS,
    } satisfies FindingHandoffRequest;
    const claimedAt = this.clock();
    const claimToken = this.claimTokenFactory();
    const claimed = await this.workItemStore.claimHandoff(projectId, handoff.id, {
      claimToken,
      claimedAt,
      claimExpiresAt: claimedAt + FINDING_HANDOFF_CLAIM_TTL_MS,
    });
    if (!claimed) {
      const current = await this.workItemStore.getHandoff(projectId, handoff.id);
      if (current?.status === 'completed' && current.workItemId) {
        const workItem = await this.workItemStore.get(projectId, current.workItemId);
        if (workItem) return workItem;
      }
      throw new FindingHandoffError(
        `Finding ${finding.id} handoff is already in progress.`,
        'HANDOFF_IN_PROGRESS',
      );
    }

    const adapter = this.providerAdapters.find(
      (candidate) => candidate.provider === handoff.provider,
    );
    if (!adapter) {
      const message = `${handoff.provider} adapter is unavailable`;
      await this.workItemStore.failHandoff(projectId, handoff.id, {
        claimToken,
        message,
        failedAt: this.clock(),
      });
      throw new FindingHandoffError(
        `${handoff.provider} work item provider is unavailable.`,
        'PROVIDER_UNAVAILABLE',
      );
    }

    let snapshot: ExternalFindingWorkItemSnapshot;
    try {
      snapshot =
        (await adapter.findExisting(projectId, request)) ??
        (await adapter.create(projectId, request));
    } catch (error) {
      await this.workItemStore.failHandoff(projectId, handoff.id, {
        claimToken,
        message: errorMessage(error),
        failedAt: this.clock(),
      });
      if (error instanceof FindingHandoffError) throw error;
      throw new FindingHandoffError(
        `Finding handoff provider is unavailable: ${errorMessage(error)}`,
        'PROVIDER_UNAVAILABLE',
      );
    }

    const completed = await this.workItemStore.completeHandoff(projectId, handoff.id, {
      workItemId: this.workItemIdFactory(),
      snapshot,
      claimToken,
      completedAt: this.clock(),
    });
    if (completed) {
      await this.confirmFinding(projectId, finding);
      return completed;
    }

    const current = await this.workItemStore.getHandoff(projectId, handoff.id);
    if (current?.status === 'completed' && current.workItemId) {
      const workItem = await this.workItemStore.get(projectId, current.workItemId);
      if (workItem) return workItem;
    }
    throw new FindingHandoffError(
      `Finding handoff ${handoff.id} lost its claim before completion.`,
      'HANDOFF_IN_PROGRESS',
    );
  }

  private async requireHandoffFinding(projectId: string, findingId: string): Promise<Finding> {
    const finding = await this.findingStore.getFinding(projectId, findingId);
    if (!finding)
      throw new FindingHandoffError(`Finding ${findingId} not found.`, 'FINDING_NOT_FOUND');
    if (finding.reviewStatus === 'dismissed') {
      throw new FindingHandoffError(
        `Finding ${findingId} is dismissed and cannot be handed off.`,
        'FINDING_DISMISSED',
      );
    }
    return finding;
  }

  private async requireCurrentHandoff(
    projectId: string,
    findingId: string,
    handoffId: string,
  ): Promise<FindingHandoff> {
    const handoff = await this.workItemStore.getHandoff(projectId, handoffId);
    if (!handoff || handoff.findingId !== findingId) {
      throw new FindingHandoffError(`Finding handoff ${handoffId} not found.`, 'HANDOFF_NOT_FOUND');
    }
    if (!handoff.isCurrent) {
      throw new FindingHandoffError(
        `Finding handoff ${handoffId} is no longer current.`,
        'HANDOFF_NOT_CURRENT',
      );
    }
    return handoff;
  }

  private async requireCurrentWorkItem(
    projectId: string,
    findingId: string,
    workItemId: string,
  ): Promise<FindingWorkItem> {
    const workItem = await this.workItemStore.get(projectId, workItemId);
    if (!workItem || workItem.findingId !== findingId) {
      throw new FindingHandoffError(
        `Finding work item ${workItemId} not found.`,
        'WORK_ITEM_NOT_FOUND',
      );
    }
    const current = await this.workItemStore.getPrimaryForFinding(projectId, findingId);
    if (!workItem.isPrimary || current?.id !== workItemId) {
      throw new FindingHandoffError(
        `Finding work item ${workItemId} is no longer current.`,
        'WORK_ITEM_NOT_CURRENT',
      );
    }
    return workItem;
  }

  private async confirmFinding(projectId: string, finding: Finding): Promise<void> {
    if (finding.reviewStatus !== 'confirmed') {
      await this.findingStore.updateFinding(projectId, finding.id, { reviewStatus: 'confirmed' });
    }
  }
}

function normalizedDestination(
  destination: Record<string, string> | undefined,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(destination ?? {})
      .map(([key, value]) => [key.trim(), value.trim()])
      .filter(([key, value]) => key && value),
  );
}

function workItemTitle(finding: Finding): string {
  return `[Provon] ${finding.title}`;
}

export function buildWorkItemBody(finding: Finding): string {
  const lines: string[] = [
    '## Goal',
    '',
    finding.suggestedFix ?? `Address the diagnosed problem: ${finding.title}.`,
    '',
  ];
  if (finding.summary) lines.push('## What is wrong', '', finding.summary, '');
  if (finding.rootCauseSummary) lines.push('## Cause assessment', '', finding.rootCauseSummary, '');
  const evidence = formatEvidence(finding);
  if (evidence) lines.push('## Evidence', '', evidence, '');
  lines.push(
    '## Evidence window',
    '',
    `${finding.evidenceWindow.startMs} - ${finding.evidenceWindow.endMs}`,
    '',
  );
  const anchor = formatAnchor(finding.diagnosticAnchor);
  if (anchor) lines.push('## Diagnostic anchor', '', anchor, '');
  lines.push(
    '## Verification',
    '',
    'Document how the change was verified before completing this work item.',
    '',
  );
  return lines.join('\n');
}

function formatEvidence(finding: Finding): string | null {
  if (finding.evidenceRefs.length === 0) return null;
  return finding.evidenceRefs
    .map((item) => {
      const label = item.title ?? item.ref;
      const detail = item.summary ? ` - ${item.summary}` : '';
      const link = item.url ? ` (${item.url})` : '';
      return `- ${label}${detail}${link}`;
    })
    .join('\n');
}

function formatAnchor(anchor: EvidenceLocation | null): string | null {
  if (!anchor) return null;
  const location = [
    anchor.conversationId ? `conversation ${anchor.conversationId}` : null,
    anchor.traceId ? `trace ${anchor.traceId}` : null,
    anchor.spanId ? `span ${anchor.spanId}` : null,
  ]
    .filter(Boolean)
    .join(', ');
  const quotes = anchor.quotes.map((quote) => `> ${quote.quote}`).join('\n\n');
  return [location, quotes].filter(Boolean).join('\n\n') || null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
