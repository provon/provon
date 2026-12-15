import type { Component } from 'svelte';
import Bug from '@lucide/svelte/icons/bug';
import CircleHelp from '@lucide/svelte/icons/circle-help';
import ClipboardCheck from '@lucide/svelte/icons/clipboard-check';
import ClipboardList from '@lucide/svelte/icons/clipboard-list';
import MessageSquare from '@lucide/svelte/icons/message-square';
import ShieldAlert from '@lucide/svelte/icons/shield-alert';
import Wrench from '@lucide/svelte/icons/wrench';
import type { DiagnosticRuleKey } from '@provon/diagnostics/rules/definitions';
import type { FindingStage } from '@provon/diagnostics/taxonomy/finding-types';
import type { FindingListItemWithWorkItem as Finding } from '@provon/diagnostics/findings/views';
import { findingStage } from './finding-stage-model';

export type FindingIconComponent = Component<{ class?: string }>;

/** Representative icon for each agent-loop stage. */
export const findingStageIcons: Record<FindingStage, FindingIconComponent> = {
  understanding: CircleHelp,
  planning: ClipboardList,
  execution: Wrench,
  verification: ClipboardCheck,
  'final-answer': MessageSquare,
  runtime: Bug,
};

const diagnosticRuleIcons: Record<DiagnosticRuleKey, FindingIconComponent> = {
  'runtime-reliability': Bug,
  'tool-correctness': Wrench,
  'task-fulfillment': ClipboardList,
  'answer-grounding': MessageSquare,
  safety: ShieldAlert,
};

export function iconForDiagnosticRule(ruleKey: DiagnosticRuleKey): FindingIconComponent {
  return diagnosticRuleIcons[ruleKey];
}

export function iconForFinding(finding: Finding): FindingIconComponent {
  return findingStageIcons[findingStage(finding)];
}

/** Resolve the leading icon for a finding. */
export function findingStageIcon(finding: Finding): FindingIconComponent {
  return iconForFinding(finding);
}
