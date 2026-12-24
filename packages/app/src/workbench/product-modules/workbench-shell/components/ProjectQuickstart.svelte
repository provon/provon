<script lang="ts">
  import type { RulesDocument } from '$lib/api/rules';
  import { Button } from '$lib/components/ui/button';
  import * as Popover from '$lib/components/ui/popover';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import Code from '@lucide/svelte/icons/code';
  import KeyRound from '@lucide/svelte/icons/key-round';
  import ProjectSetupGuide from '../../onboarding/components/project-setup/ProjectSetupGuide.svelte';
  import BaselineRulesCheck from '../../onboarding/components/project-setup/BaselineRulesCheck.svelte';

  let {
    projectId,
    projectActivatedAt,
    apiBaseUrl,
    maskedApiKey = null,
    initialGuardrails = null,
    initialLoadError = null,
  }: {
    projectId: string;
    projectActivatedAt: number | null;
    apiBaseUrl: string;
    maskedApiKey?: string | null;
    initialGuardrails?: RulesDocument['guardrails'] | null;
    initialLoadError?: string | null;
  } = $props();

  let open = $state(false);

  const apiKeysHref = $derived(workspaceProjectRoutes.apiKeys(projectId));
  const projectNeedsActivation = $derived(projectActivatedAt === null);
</script>

<Popover.Root bind:open>
  <Popover.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        id="project-quickstart-trigger"
        type="button"
        variant="ghost"
        size={projectNeedsActivation ? 'sm' : 'icon-lg'}
        class={projectNeedsActivation
          ? 'relative h-8 gap-1.5 rounded-md px-2 text-label font-medium text-muted-foreground hover:text-foreground'
          : 'relative size-8 rounded-md text-muted-foreground hover:text-foreground'}
        aria-label={projectNeedsActivation
          ? 'Open project quickstart - project not activated'
          : 'Open project quickstart'}
      >
        <Code class="size-4" />
        {#if projectNeedsActivation}
          <span>Set up</span>
          <span class="size-1.5 rounded-full bg-warning" aria-hidden="true"></span>
          <span class="sr-only">Project not activated</span>
        {/if}
      </Button>
    {/snippet}
  </Popover.Trigger>

  <Popover.Content
    align="end"
    side="bottom"
    sideOffset={8}
    collisionPadding={8}
    class="z-(--z-shell-overlay) max-h-[min(42rem,var(--bits-popover-content-available-height))] w-[min(42rem,calc(100vw-1rem))] overflow-y-auto overscroll-contain rounded-md border-border bg-popover p-3.5 shadow-lg"
  >
    <div class="space-y-3">
      <ProjectSetupGuide
        {projectId}
        {apiBaseUrl}
        {maskedApiKey}
        {projectActivatedAt}
        defaultGuide="hooks"
      >
        {#snippet tabRowAction()}
          <Button
            href={apiKeysHref}
            variant="ghost"
            size="sm"
            class="h-7 shrink-0 gap-1.5 rounded-md px-1.5 text-caption font-medium text-muted-foreground hover:bg-muted/45 hover:text-foreground"
          >
            <KeyRound class="size-3.5" />
            API key
          </Button>
        {/snippet}
      </ProjectSetupGuide>
      <BaselineRulesCheck
        {projectId}
        compact
        {initialGuardrails}
        {initialLoadError}
      />
    </div>
  </Popover.Content>
</Popover.Root>
