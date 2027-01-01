<script lang="ts">
  import { page } from '$app/state';
  import { onDestroy } from 'svelte';
  import { toast } from 'svelte-sonner';
  import { Button, type ButtonVariant } from '$lib/components/ui/button';
  import * as Popover from '$lib/components/ui/popover';
  import { organizationSlugForProject, workspaceOrganizationRoutes } from '$lib/workspace/organization-routes';
  import type { WorkspaceSummary } from '@provon/api/workbench/api-types';
  import { resolveMcpEndpoint } from '$lib/workspace/public-service-base-url';
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import Copy from '@lucide/svelte/icons/copy';
  import KeyRound from '@lucide/svelte/icons/key-round';
  import PlugZap from '@lucide/svelte/icons/plug-zap';
  import {
    buildMcpAgentInstructions,
    buildMcpScopedEndpoint,
    type McpAgentHarness,
    type McpAgentScope,
  } from '../mcp-agent-config';
  import type { McpConnectTarget } from '../mcp-tool-exposure';

  const agents: Array<{ id: McpAgentHarness; label: string; icon: string }> = [
    { id: 'claude-code', label: 'Claude Code', icon: '/icons/claudecode.svg' },
    { id: 'codex', label: 'Codex', icon: '/icons/codex.svg' },
    { id: 'cursor', label: 'Cursor', icon: '/icons/cursor.svg' },
  ];

  let {
    projectSlug,
    mcpLabel,
    mcpConfigName,
    ready,
    blockedTitle = 'Finish setup before using this MCP',
    blockedDescription =
      'Resolve the connection, authentication, tool publishing, or access rule shown on this page.',
    targets = [],
    disabled = false,
    disabledTitle = 'Publish a tool before connecting an agent.',
    gatewayPaused = false,
    buttonVariant = 'default',
  }: {
    projectSlug: string;
    mcpLabel: string;
    mcpConfigName: string;
    ready: boolean;
    blockedTitle?: string;
    blockedDescription?: string;
    /** Project-level targets. When omitted the guide describes one server. */
    targets?: ReadonlyArray<McpConnectTarget>;
    disabled?: boolean;
    disabledTitle?: string;
    gatewayPaused?: boolean;
    buttonVariant?: ButtonVariant;
  } = $props();

  let open = $state(false);
  let harness = $state<McpAgentHarness>('claude-code');
  let scope = $state<McpAgentScope>('local');
  let copied = $state(false);
  let copyTimer: number | null = null;
  let selectedTargetId = $state<string | null>(null);

  const targetList = $derived(targets ?? []);
  const activeTarget = $derived(
    targetList.find((target) => target.id === (selectedTargetId ?? mcpConfigName)) ??
      targetList.find((target) => target.id === mcpConfigName) ??
      targetList[0] ??
      null,
  );
  const activeConfigName = $derived(activeTarget?.id ?? mcpConfigName);
  const activeLabel = $derived(activeTarget?.label ?? mcpLabel);
  const activeReady = $derived(activeTarget ? activeTarget.toolCount > 0 : ready);
  const activeWarning = $derived(
    gatewayPaused
      ? 'The MCP gateway is off for this project, so no tools can run.'
      : activeTarget?.access === 'discover_only'
        ? 'Only discovery is allowed. The agent will see tools but calls will be denied.'
        : activeTarget?.access === 'none'
          ? 'No allow rule covers a published tool. The agent will connect but discover no tools.'
          : null,
  );

  const endpoint = $derived(
    buildMcpScopedEndpoint(resolveMcpEndpoint(page.url), activeConfigName),
  );
  const instructions = $derived(
    buildMcpAgentInstructions(harness, {
      endpoint,
      configName: activeConfigName,
      scope,
    }),
  );
  const organizationSlug = $derived(
    organizationSlugForProject(
      (page.data as { workspace?: WorkspaceSummary | null }).workspace,
      projectSlug,
    ),
  );
  const apiKeysHref = $derived(
    organizationSlug ? workspaceOrganizationRoutes.apiKeys(organizationSlug) : null,
  );
  const scopes = $derived<McpAgentScope[]>(
    harness === 'claude-code' ? ['local', 'project', 'user'] : ['project', 'user'],
  );

  $effect(() => {
    if (harness !== 'claude-code' && scope === 'local') scope = 'user';
  });

  $effect(() => {
    if (targetList.length === 0) return;
    if (selectedTargetId && targetList.some((target) => target.id === selectedTargetId)) return;
    selectedTargetId =
      targetList.find((target) => target.id === mcpConfigName)?.id ?? targetList[0]!.id;
  });

  onDestroy(() => {
    if (copyTimer !== null) window.clearTimeout(copyTimer);
  });

  function agentButtonClass(agent: McpAgentHarness): string {
    return [
      'inline-flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2.5 text-label font-medium leading-none transition-colors',
      harness === agent
        ? 'bg-background text-foreground ring-1 ring-border/70'
        : 'text-muted-foreground hover:bg-background/50 hover:text-foreground',
    ].join(' ');
  }

  function scopeButtonClass(option: McpAgentScope): string {
    return [
      'inline-flex h-7 items-center rounded-md px-2 text-label font-medium leading-none transition-colors',
      'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60',
      scope === option ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
    ].join(' ');
  }

  function scopeLabel(option: McpAgentScope): string {
    return option === 'local' ? 'Local' : option === 'project' ? 'Project' : 'User';
  }

  async function copyConfig(): Promise<void> {
    if (!navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(instructions.config);
      copied = true;
      if (copyTimer !== null) window.clearTimeout(copyTimer);
      copyTimer = window.setTimeout(() => (copied = false), 1500);
    } catch {
      toast.error('Could not copy the configuration.');
    }
  }
</script>

<Popover.Root bind:open>
  <Popover.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        title={disabled ? disabledTitle : 'Connect agent'}
        disabled={disabled}
        variant={buttonVariant}
        class="h-8 w-auto shrink-0 justify-center gap-1.5 rounded-full px-3.5 text-label font-medium shadow-none"
      >
        <PlugZap class="size-4" />
        Connect agent
      </Button>
    {/snippet}
  </Popover.Trigger>

  <Popover.Content
    align="end"
    side="bottom"
    sideOffset={8}
    collisionPadding={8}
    class="z-(--z-shell-overlay) max-h-[min(42rem,var(--bits-popover-content-available-height))] w-[min(42rem,calc(100vw-1rem))] gap-0 overflow-y-auto overscroll-contain rounded-2xl bg-popover p-4 shadow-lg"
  >
    <div class="flex items-start justify-between gap-3">
      <div class="flex min-w-0 items-start gap-2.5">
        <span
          class="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted/35 text-muted-foreground"
        >
          <PlugZap class="size-3.5" />
        </span>
        <div class="min-w-0">
          <div class="text-subhead font-semibold tracking-tight-title text-foreground">
            Connect agent
          </div>
          <div class="mt-0.5 text-label leading-4 text-muted-foreground">
            Connect an agent to {activeLabel}.
          </div>
        </div>
      </div>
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
    </div>

    <div class="mt-2 rounded-md bg-muted/10 p-2.5">
      {#if targetList.length > 1}
        <div class="mb-2 flex items-center gap-2">
          <span class="shrink-0 text-caption text-muted-foreground">Target</span>
          <div class="relative min-w-0 flex-1">
            <select
              class="h-7 w-full cursor-pointer appearance-none rounded-md border border-border/70 bg-background px-2 pr-7 text-label text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring/60"
              aria-label="Connection target"
              value={activeConfigName}
              onchange={(event) => (selectedTargetId = event.currentTarget.value)}
            >
              {#each targetList as target (target.id)}
                <option value={target.id}>
                  {target.label} · {target.toolCount}
                  {target.toolCount === 1 ? 'tool' : 'tools'}
                </option>
              {/each}
            </select>
            <ChevronDown
              class="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
          </div>
        </div>
      {/if}

      <div class="flex items-center gap-0.5" role="tablist" aria-label="Agent">
        {#each agents as agent (agent.id)}
          <button
            type="button"
            role="tab"
            aria-selected={harness === agent.id}
            class={agentButtonClass(agent.id)}
            onclick={() => (harness = agent.id)}
          >
            <span
              class="flex size-5 shrink-0 items-center justify-center rounded-md border bg-muted dark:border-transparent dark:bg-white"
            >
              <img src={agent.icon} alt="" class="size-3.5 shrink-0" />
            </span>
            <span class="min-w-0 truncate">{agent.label}</span>
          </button>
        {/each}
      </div>

      {#if !activeReady}
        <div
          class="mt-3 flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-caption"
          title={blockedDescription}
        >
          <span class="mt-1 size-1.5 shrink-0 rounded-full bg-warning"></span>
          <span class="font-medium text-warning">{blockedTitle}</span>
        </div>
      {/if}

      {#if activeWarning}
        <div
          class="mt-2 flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-caption"
        >
          <span class="mt-1 size-1.5 shrink-0 rounded-full bg-warning"></span>
          <span class="font-medium text-warning">{activeWarning}</span>
        </div>
      {/if}

      <div class="mt-3 overflow-hidden rounded-lg border border-border/70 bg-muted/20">
        <div
          class="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/30 px-2 py-1"
        >
          <div class="flex min-w-0 items-center gap-0.5" aria-label="Configuration scope">
            {#each scopes as option}
              <button
                type="button"
                class={scopeButtonClass(option)}
                aria-pressed={scope === option}
                onclick={() => (scope = option)}
              >
                {scopeLabel(option)}
              </button>
            {/each}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="h-7 shrink-0 gap-1.5 rounded-md px-2 text-label font-medium text-muted-foreground hover:bg-muted/40 hover:text-foreground"
            onclick={copyConfig}
            disabled={!activeReady}
          >
            {#if copied}
              <Check class="size-3.5" />
              Copied
            {:else}
              <Copy class="size-3.5" />
              Copy config
            {/if}
          </Button>
        </div>
        <pre
          class="max-h-60 overflow-auto whitespace-pre-wrap p-3 text-caption leading-5 text-foreground shadow-none"
        ><code class="block">{instructions.config}</code></pre>
      </div>

      <div class="mt-2 flex min-w-0 items-center gap-2 px-1 text-caption text-muted-foreground">
        <KeyRound class="size-3.5 shrink-0" />
        <span class="min-w-0 flex-1 truncate">{instructions.installLocation}</span>
        {#if apiKeysHref}
          <a
            href={apiKeysHref}
            class="shrink-0 underline-offset-4 hover:text-foreground hover:underline"
            title="Create or update an organization API key with the mcp:invoke capability."
          >
            Requires <code class="font-mono">mcp:invoke</code>
          </a>
        {:else}
          <span>Requires <code class="font-mono">mcp:invoke</code></span>
        {/if}
      </div>
    </div>
  </Popover.Content>
</Popover.Root>
