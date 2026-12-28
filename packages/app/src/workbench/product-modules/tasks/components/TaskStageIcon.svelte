<script lang="ts">
  import { agentTaskStatusGroup, type AgentTaskStage } from '@provon/tasks/tasks';
  import { cn } from '$lib/utils';
  import {
    agentTaskCancelingIcon,
    agentTaskStageIcon,
  } from './task-stage-icons';
  import {
    agentTaskStageTone,
    agentTaskStatusLabel,
    type TaskStageBadgeVariant,
  } from './task-view';

  let {
    stage,
    canceling = false,
    class: className = '',
  }: { stage: AgentTaskStage; canceling?: boolean; class?: string } = $props();

  const TONE_CLASS: Record<TaskStageBadgeVariant, string> = {
    secondary: 'text-muted-foreground',
    info: 'text-info',
    success: 'text-success',
    destructive: 'text-destructive',
    warning: 'text-warning',
  };

  const label = $derived(canceling ? 'Cancellation requested' : agentTaskStatusLabel(stage));
  const tone = $derived<TaskStageBadgeVariant>(
    canceling ? 'warning' : agentTaskStageTone(stage),
  );
  const Icon = $derived(canceling ? agentTaskCancelingIcon : agentTaskStageIcon(stage));
  const spinning = $derived(
    !canceling && agentTaskStatusGroup(stage) === 'in_progress',
  );
</script>

<span
  class={cn(
    'pointer-events-none absolute -right-1.5 -bottom-1.5 flex size-3.5 items-center justify-center rounded-full bg-card',
    TONE_CLASS[tone],
    className,
  )}
  role="img"
  aria-label={label}
>
  <Icon class={cn('size-3', spinning && 'motion-safe:animate-spin')} aria-hidden="true" />
</span>
