import type { FindingStage } from '@provon/diagnostics/taxonomy/finding-types';
import type { FindingListItemWithWorkItem as Finding } from '@provon/diagnostics/findings/views';

/** Human-facing labels for each agent-loop stage. */
export const findingStageLabels: Record<FindingStage, string> = {
  understanding: 'Understanding',
  planning: 'Planning',
  execution: 'Execution',
  verification: 'Verification',
  'final-answer': 'Final answer',
  runtime: 'Runtime',
};

/** Stable finding type key. */
export function findingTypeKey(finding: Finding): string {
  return finding.categoryKey;
}

/** Agent-loop stage used for icons, labels and facet filters. */
export function findingStage(finding: Finding): FindingStage {
  return finding.stage;
}

/** Human-facing type label. */
export function findingTypeLabel(finding: Finding): string {
  return finding.categoryLabel;
}
