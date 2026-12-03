import type { FindingDismissalReason } from '@provon/diagnostics/types';

export interface FindingDismissalOption {
  value: FindingDismissalReason;
  label: string;
  description: string;
}

export const FINDING_DISMISSAL_OPTIONS: readonly FindingDismissalOption[] = [
  {
    value: 'false_positive',
    label: 'False positive',
    description: 'The evidence does not represent a real problem.',
  },
  {
    value: 'duplicate',
    label: 'Duplicate',
    description: 'Another Finding already tracks the same problem.',
  },
  {
    value: 'accepted_risk',
    label: 'Accepted risk',
    description: 'The problem is understood and intentionally left unresolved.',
  },
  {
    value: 'not_actionable',
    label: 'Not actionable',
    description: 'The problem is real, but this project cannot take useful action.',
  },
  {
    value: 'other',
    label: 'Other',
    description: 'None of the standard reasons apply.',
  },
];

export function findingDismissalReasonLabel(
  reason: FindingDismissalReason | null | undefined,
): string | null {
  return FINDING_DISMISSAL_OPTIONS.find((option) => option.value === reason)?.label ?? null;
}
