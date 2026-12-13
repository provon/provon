import type { Finding } from '@provon/diagnostics/findings/finding';

/**
 * Persistence-side notification hook for Finding writes. Composition wires an
 * implementation that fans out outbound webhook events. The store invokes the
 * observer only after a write has converged (CAS retries do not notify).
 */
export type FindingChangeKind = 'created' | 'updated';

export interface FindingChangeObserver {
  onFindingChange(
    projectId: string,
    finding: Finding,
    change: FindingChangeKind,
  ): Promise<void> | void;
}
