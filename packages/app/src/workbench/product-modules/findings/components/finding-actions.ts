import type {
  FindingListItemWithWorkItem,
  FindingWithWorkItem,
} from '@provon/diagnostics/findings/views';
import type { FindingWorkItemProvider } from '@provon/diagnostics/work-items';

export interface FindingActionState {
  canAbandonHandoff: boolean;
  canConfirm: boolean;
  canDismiss: boolean;
  canReplaceHandoff: boolean;
  canResolveManually: boolean;
  canRetryHandoff: boolean;
  providerConnected: boolean;
}

export function findingActionState(
  finding: FindingListItemWithWorkItem | FindingWithWorkItem,
  connectedProviders: ReadonlySet<FindingWorkItemProvider>,
): FindingActionState {
  const handoff = finding.handoff;
  const workItem = finding.workItem;
  const provider = handoff?.provider ?? workItem?.provider;
  const providerConnected = provider ? connectedProviders.has(provider) : false;
  const terminalWorkItem =
    workItem?.status === 'done' || workItem?.status === 'canceled' || workItem === null;
  const failedHandoff = handoff?.status === 'failed';

  return {
    canAbandonHandoff: Boolean(failedHandoff),
    canConfirm: finding.reviewStatus !== 'confirmed',
    canDismiss:
      finding.reviewStatus !== 'dismissed' && handoff?.status !== 'pending' && terminalWorkItem,
    canReplaceHandoff: Boolean(
      workItem &&
      connectedProviders.size > 0 &&
      (workItem.status === 'canceled' || !providerConnected),
    ),
    canResolveManually:
      finding.reviewStatus !== 'dismissed' &&
      finding.resolutionStatus !== 'resolved' &&
      handoff?.status !== 'pending' &&
      terminalWorkItem,
    canRetryHandoff: Boolean(failedHandoff && providerConnected),
    providerConnected,
  };
}
