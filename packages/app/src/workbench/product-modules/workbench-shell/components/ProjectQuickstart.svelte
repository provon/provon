<script lang="ts">
  import { page } from '$app/state';
  import { Button } from '$lib/components/ui/button';
  import * as Popover from '$lib/components/ui/popover';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import type { GatewayStatusSummary } from '$lib/workspace/gateway-status';
  import Code from '@lucide/svelte/icons/code';
  import KeyRound from '@lucide/svelte/icons/key-round';
  import ProjectSetupGuide from '../../onboarding/components/project-setup/ProjectSetupGuide.svelte';

  let {
    projectId,
    projectActivatedAt,
    gatewayBaseUrl,
    maskedApiKey = null,
    gatewayStatus = null,
  }: {
    projectId: string;
    projectActivatedAt: number | null;
    gatewayBaseUrl: string;
    maskedApiKey?: string | null;
    gatewayStatus?: GatewayStatusSummary | null;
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
        size="icon-lg"
        class="relative size-8 rounded-md text-muted-foreground hover:text-foreground"
        aria-label={projectNeedsActivation
          ? 'Open project quickstart - project not activated'
          : 'Open project quickstart'}
      >
        <Code class="size-4" />
        {#if projectNeedsActivation}
          <span
            class="absolute right-1 top-1 size-1.5 rounded-full bg-warning ring-2 ring-background"
            aria-hidden="true"
          ></span>
          <span class="sr-only">Project not activated</span>
        {/if}
      </Button>
    {/snippet}
  </Popover.Trigger>

  <Popover.Content
    align="end"
    side="bottom"
    sideOffset={8}
    class="z-(--z-shell-overlay) max-h-[min(42rem,calc(100vh-1rem))] w-[min(42rem,calc(100vw-1rem))] overflow-y-auto rounded-md border-border bg-popover p-3.5 shadow-lg"
  >
    <div class="flex items-start justify-between gap-3">
      <div class="flex min-w-0 items-start gap-2.5">
        <span class="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted/35 text-muted-foreground">
          <Code class="size-3.5" />
        </span>
        <div class="min-w-0">
          <div class="text-subhead font-semibold tracking-tight-title text-foreground">Connect this project</div>
          <div class="mt-0.5 text-label leading-4 text-muted-foreground">Route model calls through the Gateway, or install agent hooks for tool-call guardrails.</div>
        </div>
      </div>
      <Button
        href={apiKeysHref}
        variant="ghost"
        size="sm"
        class="h-7 shrink-0 gap-1.5 rounded-md px-1.5 text-caption font-medium text-muted-foreground hover:bg-muted/45 hover:text-foreground"
      >
        <KeyRound class="size-3.5" />
        API key
      </Button>
    </div>

    <div class="mt-3.5">
      <ProjectSetupGuide
        {projectId}
        {gatewayBaseUrl}
        {maskedApiKey}
        {gatewayStatus}
        defaultGuide={page.url.pathname.includes('/traces') ? 'hooks' : 'gateway'}
      />
    </div>
  </Popover.Content>
</Popover.Root>
