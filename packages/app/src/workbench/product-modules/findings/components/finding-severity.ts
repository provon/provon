import type { FindingSeverity } from '@provon/diagnostics/types';
import type { BadgeVariant } from '$lib/components/ui/badge';

/** Badge tone for a finding severity, shared by the table, drawer, and previews. */
export function findingSeverityBadgeVariant(severity: FindingSeverity | null): BadgeVariant {
  switch (severity) {
    case 'critical':
    case 'high':
      return 'destructive';
    case 'medium':
      return 'warning';
    case 'low':
      return 'info';
    default:
      return 'secondary';
  }
}

/** Human-facing capitalized severity label, treating missing severity as info. */
export function findingSeverityLabel(severity: FindingSeverity | null): string {
  const value = severity ?? 'info';
  return value.charAt(0).toUpperCase() + value.slice(1);
}
