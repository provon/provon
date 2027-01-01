<script lang="ts">
  import type { AgentTaskView } from '@provon/tasks/tasks';
  import { cn } from '$lib/utils';
  import { agentTaskCancelingIcon, agentTaskStageIcon } from './task-stage-icons';
  import {
    agentTaskDisplayStatus,
    agentTaskDisplayToneClass,
    isAgentTaskCanceling,
  } from './task-view';

  let { task }: { task: AgentTaskView } = $props();

  const status = $derived(agentTaskDisplayStatus(task));
  const Icon = $derived(
    isAgentTaskCanceling(task) ? agentTaskCancelingIcon : agentTaskStageIcon(task.stage),
  );
</script>

<span
  class={cn(
    'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-caption font-medium',
    agentTaskDisplayToneClass(status.tone),
  )}
  data-task-status={task.stage}
>
  <Icon class="size-3.5 shrink-0" aria-hidden="true" />
  <span>{status.label}</span>
</span>
