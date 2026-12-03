import type { FindingHandoff, FindingWorkItem } from './types.js';

export function workItemBlocksFindingLifecycle(workItem: FindingWorkItem | null): boolean {
  return (
    workItem !== null &&
    workItem.isPrimary &&
    workItem.status !== 'done' &&
    workItem.status !== 'canceled'
  );
}

export function handoffIsRetryable(handoff: FindingHandoff): boolean {
  return handoff.isCurrent && handoff.status === 'failed';
}
