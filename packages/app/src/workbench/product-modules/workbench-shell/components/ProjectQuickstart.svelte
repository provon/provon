<script lang="ts">
  import { onMount } from 'svelte';
  import { Button } from '$lib/components/ui/button';
  import * as Popover from '$lib/components/ui/popover';
  import { page } from '$app/state';
  import { organizationSlugForProject, workspaceOrganizationRoutes } from '$lib/workspace/organization-routes';
  import type { WorkspaceSummary } from '@provon/api/workbench/api-types';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import Code from '@lucide/svelte/icons/code';
  import KeyRound from '@lucide/svelte/icons/key-round';
  import X from '@lucide/svelte/icons/x';
  import ProjectSetupGuide from '../../onboarding/components/project-setup/ProjectSetupGuide.svelte';

  let {
    projectId,
    projectActivatedAt,
    apiBaseUrl,
    maskedApiKey = null,
    userId = '',
  }: {
    projectId: string;
    projectActivatedAt: number | null;
    apiBaseUrl: string;
    maskedApiKey?: string | null;
    userId?: string;
  } = $props();

  let open = $state(false);
  let dismissed = $state(false);

  const organizationSlug = $derived(
    organizationSlugForProject(
      (page.data as { workspace?: WorkspaceSummary | null }).workspace,
      projectId,
    ),
  );
  const apiKeysHref = $derived(
    organizationSlug ? workspaceOrganizationRoutes.apiKeys(organizationSlug) : null,
  );
  const dismissKey = $derived(
    `provon.workbench.setupCardDismissed.${projectId}.${userId || 'anonymous'}`,
  );
  const projectNeedsSetup = $derived(projectActivatedAt === null);

  onMount(() => {
    try {
      dismissed = window.localStorage.getItem(dismissKey) === '1';
    } catch {
      // Storage can be denied (private mode); the card still works in memory.
    }
  });

  function dismiss(): void {
    dismissed = true;
    open = false;
    try {
      window.localStorage.setItem(dismissKey, '1');
    } catch {
      // Storage can be denied (private mode); dismissal still applies in memory.
    }
  }
</script>

{#if projectNeedsSetup && !dismissed}
  <div class="relative rounded-xl border border-border/70 bg-card p-2.5 shadow-xs">
    <Popover.Root bind:open>
      <Popover.Trigger>
        {#snippet child({ props })}
          <button
            {...props}
            type="button"
            class="flex w-full flex-col gap-1.5 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
            aria-label="Open project setup"
          >
            <span class="flex items-center gap-2">
              <span class="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-foreground">
                <Code class="size-3.5" />
              </span>
              <span class="min-w-0 flex-1 truncate pr-6 text-label font-semibold text-foreground">
                Finish setup
              </span>
            </span>
            <span class="text-caption leading-relaxed text-muted-foreground">
              Connect an agent to run tasks in this project.
            </span>
            <span class="inline-flex h-7 items-center gap-1 self-start rounded-md bg-muted px-2 text-caption font-medium text-foreground">
              Set up
              <ArrowRight class="size-3.5" />
            </span>
          </button>
        {/snippet}
      </Popover.Trigger>

      <Popover.Content
        align="start"
        side="top"
        sideOffset={8}
        collisionPadding={8}
        class="z-(--z-shell-overlay) max-h-[min(42rem,var(--bits-popover-content-available-height))] w-[min(42rem,calc(100vw-1rem))] overflow-y-auto overscroll-contain rounded-md border-border bg-popover p-3.5 shadow-lg"
      >
        <ProjectSetupGuide
          {projectId}
          {apiBaseUrl}
          {maskedApiKey}
          {projectActivatedAt}
          defaultGuide="hooks"
        >
          {#snippet tabRowAction()}
            {#if apiKeysHref}
              <Button
                href={apiKeysHref}
                variant="ghost"
                size="sm"
                class="h-7 shrink-0 gap-1.5 rounded-md px-1.5 text-caption font-medium text-muted-foreground hover:bg-muted/45 hover:text-foreground"
              >
                <KeyRound class="size-3.5" />
                API key
              </Button>
            {/if}
          {/snippet}
        </ProjectSetupGuide>
      </Popover.Content>
    </Popover.Root>

    <button
      type="button"
      class="absolute end-1 top-1 flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
      aria-label="Dismiss setup"
      title="Dismiss"
      onclick={dismiss}
    >
      <X class="size-3.5" />
    </button>
  </div>
{/if}
