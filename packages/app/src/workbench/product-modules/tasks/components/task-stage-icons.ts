import type { Component } from 'svelte';
import CircleAlert from '@lucide/svelte/icons/circle-alert';
import CircleCheck from '@lucide/svelte/icons/circle-check';
import CircleStop from '@lucide/svelte/icons/circle-stop';
import CircleX from '@lucide/svelte/icons/circle-x';
import Eye from '@lucide/svelte/icons/eye';
import Hourglass from '@lucide/svelte/icons/hourglass';
import LoaderCircle from '@lucide/svelte/icons/loader-circle';
import {
  agentTaskStatusGroup,
  type AgentTaskStage,
  type AgentTaskStatusGroup,
} from '@provon/tasks/tasks';

export type TaskStageIconComponent = Component<{
  class?: string;
  'aria-hidden'?: boolean | 'true' | 'false';
}>;

/** One icon per coarse status group; the record is exhaustive over groups. */
export const agentTaskStatusIcons: Record<AgentTaskStatusGroup, TaskStageIconComponent> = {
  queued: Hourglass,
  in_progress: LoaderCircle,
  needs_input: CircleAlert,
  review: Eye,
  closed: CircleCheck,
};

/** Row status icon: queued stages share one icon, closed stages keep their outcome. */
export function agentTaskStageIcon(stage: AgentTaskStage): TaskStageIconComponent {
  return stage === 'canceled' ? CircleX : agentTaskStatusIcons[agentTaskStatusGroup(stage)];
}

/** Shown in place of the in-progress spinner while stopping waits for the runner. */
export const agentTaskCancelingIcon: TaskStageIconComponent = CircleStop;
