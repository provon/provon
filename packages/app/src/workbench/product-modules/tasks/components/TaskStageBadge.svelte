<script lang="ts">
  import type { AgentTaskStage } from '@provon/tasks/tasks';
  import { Badge } from '$lib/components/ui/badge';
  import { cn } from '$lib/utils';
  import {
    AGENT_TASK_STAGE_LABELS,
    agentTaskStageTone,
    type TaskStageBadgeVariant,
  } from './task-view';

  let { stage }: { stage: AgentTaskStage } = $props();

  const TONE_DOT_CLASS: Record<TaskStageBadgeVariant, string> = {
    secondary: 'bg-muted-foreground/40',
    info: 'bg-info',
    success: 'bg-success',
    destructive: 'bg-destructive',
    warning: 'bg-warning',
  };
</script>

<Badge variant="outline" class="text-muted-foreground">
  <span
    class={cn('size-1.5 shrink-0 rounded-full', TONE_DOT_CLASS[agentTaskStageTone(stage)])}
    aria-hidden="true"
  ></span>
  {AGENT_TASK_STAGE_LABELS[stage]}
</Badge>
