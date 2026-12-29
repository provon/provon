<script lang="ts">
  import { agentTaskStatusGroup, type AgentTaskStage } from '@provon/tasks/tasks';
  import AgentIcon from './AgentIcon.svelte';
  import {
    agentTaskCancelingIcon,
    agentTaskStageIcon,
  } from './task-stage-icons';
  import TaskProgressRing from './TaskProgressRing.svelte';
  import { agentTaskStageTone, agentTaskStatusLabel } from './task-view';

  let {
    agent,
    stage,
    canceling = false,
  }: { agent: string; stage: AgentTaskStage; canceling?: boolean } = $props();

  const label = $derived(canceling ? 'Cancellation requested' : agentTaskStatusLabel(stage));
  const tone = $derived(canceling ? 'secondary' : agentTaskStageTone(stage));
  const Icon = $derived(canceling ? agentTaskCancelingIcon : agentTaskStageIcon(stage));
  const spinning = $derived(
    !canceling && agentTaskStatusGroup(stage) === 'in_progress',
  );
</script>

<span class="task-agent-icon relative isolate flex size-6 shrink-0 items-center justify-center">
  <span
    class="agent-frame pointer-events-none absolute inset-0 -z-10 rounded-md border border-border/70 bg-muted dark:border-transparent dark:bg-white"
    aria-hidden="true"
  ></span>
  <AgentIcon {agent} />
  <span
    class="stage-icon pointer-events-none absolute flex items-center justify-center text-muted-foreground"
    data-tone={tone}
    role="img"
    aria-label={label}
  >
    {#if spinning}
      <TaskProgressRing class="size-2.5" />
    {:else}
      <Icon class="size-2.5" aria-hidden="true" />
    {/if}
  </span>
</span>

<style>
  .task-agent-icon {
    --stage-size: 0.75rem;
    --stage-overhang: 0.25rem;
    --stage-radius: calc(var(--stage-size) / 2);
    --stage-center: calc(100% + var(--stage-overhang) - var(--stage-radius));
  }

  /* Cut only the frame so the gap follows the row through hover, selection, and theme changes. */
  .agent-frame {
    mask-image: radial-gradient(
      circle at var(--stage-center) var(--stage-center),
      transparent calc(var(--stage-radius) - 0.5px),
      black var(--stage-radius)
    );
  }

  .stage-icon {
    right: calc(-1 * var(--stage-overhang));
    bottom: calc(-1 * var(--stage-overhang));
    width: var(--stage-size);
    height: var(--stage-size);
  }

  .stage-icon[data-tone='destructive'] {
    color: color-mix(in srgb, var(--muted-foreground) 65%, var(--destructive));
  }

  .stage-icon[data-tone='warning'] {
    color: color-mix(in srgb, var(--muted-foreground) 65%, var(--warning));
  }
</style>
