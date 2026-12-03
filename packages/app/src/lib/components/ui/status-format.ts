import type { BadgeVariant } from '$lib/components/ui/badge';
import { labelize } from '../data-views/cell-renderers';

/**
 * Centralised mapping from an entity status string to its display label and
 * badge variant. Replaces the previous switch-cases scattered across
 * EntityDataTable, FindingsConsole, EvalPoliciesConsole, etc.
 */

export interface StatusBadge {
  label: string;
  variant: BadgeVariant;
}

const SUCCESS_STATUSES = new Set([
  'ok',
  'identified',
  'completed',
  'confirmed',
  'resolved',
  'enabled',
  'ready',
  'active',
]);

const ERROR_STATUSES = new Set(['error', 'failed', 'dead_letter', 'failing', 'cancelled', 'open']);

const WARNING_STATUSES = new Set([
  'attention',
  'unknown',
  'unlinked',
  'anonymous',
  'queued',
  'running',
  'reviewing',
  'needs_more_evidence',
  'needs_review',
  'draft',
  'archived',
  'dismissed',
  'disabled',
]);

const STATUS_LABELS: Record<string, string> = {
  ok: 'OK',
  attention: 'Attention',
  error: 'Error',
  unknown: 'Unknown',
  unlinked: 'Unlinked',
  identified: 'Identified',
  anonymous: 'Anonymous',
  ready: 'Ready',
  draft: 'Draft',
  archived: 'Archived',
  needs_review: 'Needs review',
  needs_more_evidence: 'Needs evidence',
  failing: 'Failing',
  completed: 'Completed',
  failed: 'Failed',
  dead_letter: 'Dead letter',
  cancelled: 'Cancelled',
  queued: 'Queued',
  running: 'Running',
  open: 'Open',
  reviewing: 'Reviewing',
  confirmed: 'Confirmed',
  dismissed: 'Dismissed',
  resolved: 'Resolved',
  enabled: 'Enabled',
  disabled: 'Disabled',
  active: 'Active',
};

export function formatStatusBadge(status: string | null | undefined): StatusBadge {
  if (!status) return { label: '—', variant: 'default' };
  const variant: BadgeVariant = SUCCESS_STATUSES.has(status)
    ? 'success'
    : ERROR_STATUSES.has(status)
      ? 'error'
      : WARNING_STATUSES.has(status)
        ? 'warning'
        : 'default';
  const label = STATUS_LABELS[status] ?? labelize(status);
  return { label, variant };
}
