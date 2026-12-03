<script lang="ts">
  import { onDestroy } from 'svelte';
  import { page } from '$app/state';
  import { toast } from 'svelte-sonner';

  import { apiClient } from '$lib/api/browser-client';
  import { getProjectSetupStatus } from '$lib/api/projects';
  import { Button } from '$lib/components/ui/button';
  import * as HoverCard from '$lib/components/ui/hover-card';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import {
    deriveGatewayStatus,
    type GatewayStatusSummary,
  } from '$lib/workspace/gateway-status';
  import Check from '@lucide/svelte/icons/check';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Copy from '@lucide/svelte/icons/copy';
  import KeyRound from '@lucide/svelte/icons/key-round';
  import Server from '@lucide/svelte/icons/server';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import CodeExamplePanel from './CodeExamplePanel.svelte';
  import {
    gatewayExample,
    hooksExample,
    highlightLanguageForGateway,
    type GatewayLanguage,
  } from './example-snippets';

  type QuickstartGuide = 'gateway' | 'hooks';

  let {
    projectId,
    gatewayBaseUrl,
    apiKey = null,
    maskedApiKey = null,
    gatewayStatus = null,
    defaultGuide = 'gateway',
  }: {
    projectId: string;
    gatewayBaseUrl: string;
    apiKey?: string | null;
    maskedApiKey?: string | null;
    gatewayStatus?: GatewayStatusSummary | null;
    defaultGuide?: QuickstartGuide;
  } = $props();

  let loadedMaskedApiKey = $state<string | null>(null);
  let loadedGatewayStatus = $state<GatewayStatusSummary | null>(null);
  let activeGuide = $state<QuickstartGuide>('gateway');
  let activeGatewayExample = $state<GatewayLanguage>('python');
  let copiedEndpoint = $state<'gateway' | null>(null);
  let endpointCopyResetTimer: ReturnType<typeof setTimeout> | undefined;
  let statusLoadPromise: Promise<void> | undefined;

  const apiKeysHref = $derived(workspaceProjectRoutes.apiKeys(projectId));
  const providersHref = $derived(workspaceProjectRoutes.providers(projectId));
  const effectiveMaskedApiKey = $derived(maskedApiKey ?? loadedMaskedApiKey);
  const effectiveGatewayStatus = $derived(gatewayStatus ?? loadedGatewayStatus);
  const apiKeyKnown = $derived(effectiveMaskedApiKey !== null);
  const apiKeyMissing = $derived(effectiveMaskedApiKey === '');
  const apiKeyStatus = $derived(
    !apiKeyKnown ? 'Checking API key' : apiKeyMissing ? 'API key missing' : 'API key ready',
  );
  const apiKeyDotClass = $derived(
    !apiKeyKnown
      ? 'bg-muted-foreground/40'
      : apiKeyMissing
        ? 'bg-warning'
        : 'bg-success',
  );
  const gatewaySetupState = $derived.by(() => {
    if (!effectiveGatewayStatus || effectiveGatewayStatus.level === 'setup') {
      return { label: 'Provider needed', dotClass: 'bg-muted-foreground/40' };
    }
    if (effectiveGatewayStatus.level === 'paused') {
      return { label: 'AI Gateway paused', dotClass: 'bg-warning' };
    }
    if (effectiveGatewayStatus.level === 'attention') {
      return { label: 'Needs attention', dotClass: 'bg-destructive' };
    }
    return { label: 'AI Gateway live', dotClass: 'bg-success' };
  });
  const gatewayNeedsAttention = $derived(gatewaySetupState.label !== 'AI Gateway live');

  const gatewayCode = $derived(
    gatewayExample(activeGatewayExample, { gatewayBaseUrl, apiKey }),
  );
  const hooksCode = $derived(hooksExample());

  $effect(() => {
    activeGuide = page.url.pathname.includes('/traces') ? 'hooks' : defaultGuide;
    void loadSetupStatus();
  });

  function loadSetupStatus(): Promise<void> {
    if (statusLoadPromise) return statusLoadPromise;
    if (maskedApiKey !== null && gatewayStatus !== null) {
      return Promise.resolve();
    }
    statusLoadPromise = getProjectSetupStatus(apiClient.withProject(projectId))
      .then((status) => {
        loadedMaskedApiKey = status.maskedApiKey;
        loadedGatewayStatus = deriveGatewayStatus(status.gateway, gatewayBaseUrl);
      })
      .catch(() => {
        // Quickstart status is non-critical and must never block the page.
      });
    return statusLoadPromise;
  }

  onDestroy(() => {
    if (endpointCopyResetTimer) clearTimeout(endpointCopyResetTimer);
  });

  async function copyEndpoint(): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      toast.error('Clipboard access is unavailable. Copy it manually.');
      return;
    }

    try {
      await navigator.clipboard.writeText(gatewayBaseUrl);
      copiedEndpoint = 'gateway';
      if (endpointCopyResetTimer) clearTimeout(endpointCopyResetTimer);
      endpointCopyResetTimer = setTimeout(() => {
        copiedEndpoint = null;
      }, 1500);
      toast.success('Endpoint copied.');
    } catch {
      toast.error('Clipboard permission was denied. Copy it manually.');
    }
  }

  function guideContainerClass(guide: QuickstartGuide): string {
    const active = activeGuide === guide;
    return [
      'inline-flex h-7 min-w-0 items-center gap-1.5 rounded-md px-2.5 text-label font-medium leading-none transition-colors',
      active
        ? 'bg-background text-foreground ring-1 ring-border/70'
        : 'text-muted-foreground hover:bg-background/50 hover:text-foreground',
    ].join(' ');
  }

  const guideTabButtonClass =
    'inline-flex h-full min-w-0 items-center gap-1.5 rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60';
</script>

<div class="rounded-md bg-muted/10 p-2.5">
  <div class="flex items-center gap-0.5" role="tablist" aria-label="Quickstart guide">
    <div class={guideContainerClass('gateway')}>
      <button
        id="quickstart-gateway-tab"
        type="button"
        role="tab"
        aria-selected={activeGuide === 'gateway'}
        aria-controls="quickstart-gateway-panel"
        class={guideTabButtonClass}
        onclick={() => (activeGuide = 'gateway')}
      >
        <img src="/icons/gateway.svg" alt="" class="size-3.5 shrink-0" />
        <span class="min-w-0 truncate">AI Gateway</span>
      </button>
      <HoverCard.Root openDelay={120} closeDelay={160}>
        <HoverCard.Trigger
          class={`block size-1.5 shrink-0 rounded-full ${gatewaySetupState.dotClass}`}
          aria-label={`AI Gateway status: ${gatewaySetupState.label}`}
        />
        <HoverCard.Content
          side="bottom"
          align="start"
          sideOffset={6}
          class="z-(--z-shell-overlay) w-[min(26rem,calc(100vw-2rem))] rounded-md border-border p-3 shadow-md"
        >
          <div class="flex items-center justify-between gap-3">
            <div class="inline-flex items-center gap-1.5 text-caption font-medium leading-none text-foreground">
              <span class={`size-1.5 rounded-full ${gatewaySetupState.dotClass}`}></span>
              {gatewaySetupState.label}
            </div>
            <a
              href={providersHref}
              class="inline-flex items-center gap-0.5 text-caption font-medium leading-none text-muted-foreground no-underline hover:text-foreground"
            >
              Providers
              <ChevronRight class="size-3" />
            </a>
          </div>
          <div class="mt-2">
            <div class="flex min-w-0 items-center gap-2 rounded-md bg-muted/20 px-2 py-1.5">
              <Server class="size-3.5 shrink-0 text-muted-foreground" />
              <span class="shrink-0 text-caption font-medium text-muted-foreground">
                Endpoint
              </span>
              <code class="min-w-0 flex-1 truncate font-mono text-caption text-foreground"
                >{gatewayBaseUrl}</code>
              <button
                type="button"
                class="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60"
                aria-label="Copy AI Gateway endpoint"
                onclick={() => void copyEndpoint()}
              >
                {#if copiedEndpoint === 'gateway'}
                  <Check class="size-3.5" />
                {:else}
                  <Copy class="size-3.5" />
                {/if}
              </button>
            </div>
          </div>
        </HoverCard.Content>
      </HoverCard.Root>
      {#if gatewayNeedsAttention}
        <span class="text-muted-foreground">{gatewaySetupState.label}</span>
      {/if}
    </div>

    <div class={guideContainerClass('hooks')}>
      <button
        id="quickstart-hooks-tab"
        type="button"
        role="tab"
        aria-selected={activeGuide === 'hooks'}
        aria-controls="quickstart-hooks-panel"
        class={guideTabButtonClass}
        onclick={() => (activeGuide = 'hooks')}
      >
        <ShieldCheck class="size-3.5 shrink-0" />
        <span class="min-w-0 truncate">Hooks</span>
      </button>
      <HoverCard.Root openDelay={120} closeDelay={160}>
        <HoverCard.Trigger
          class={`block size-1.5 shrink-0 rounded-full ${apiKeyDotClass}`}
          aria-label={`Hooks status: ${apiKeyStatus}`}
        />
        <HoverCard.Content
          side="bottom"
          align="start"
          sideOffset={6}
          class="z-(--z-shell-overlay) w-[min(26rem,calc(100vw-2rem))] rounded-md border-border p-3 shadow-md"
        >
          <div class="flex items-center justify-between gap-3">
            <div class="inline-flex items-center gap-1.5 text-caption font-medium leading-none text-foreground">
              <span class={`size-1.5 rounded-full ${apiKeyDotClass}`}></span>
              {apiKeyStatus}
            </div>
            <a
              href={apiKeysHref}
              class="inline-flex items-center gap-1 text-caption font-medium leading-none text-muted-foreground no-underline hover:text-foreground"
            >
              <KeyRound class="size-3" />
              API key
              <ChevronRight class="size-3" />
            </a>
          </div>
          <p class="mt-2 text-caption leading-4 text-muted-foreground">
            Guard hooks evaluate each tool call against this project's guardrails before the agent
            runs it.
          </p>
        </HoverCard.Content>
      </HoverCard.Root>
    </div>
  </div>

  {#if activeGuide === 'gateway'}
    <div
      id="quickstart-gateway-panel"
      class="mt-3 space-y-2.5"
      role="tabpanel"
      aria-labelledby="quickstart-gateway-tab"
    >
      {#if gatewayNeedsAttention}
        <div class="flex items-center justify-between gap-3 rounded-md border border-border/80 bg-muted/30 px-3 py-2 text-caption">
          <div class="flex items-center gap-2 text-muted-foreground">
            <span class={`size-1.5 shrink-0 rounded-full ${gatewaySetupState.dotClass}`}></span>
            <span>Configure an upstream provider key before sending Gateway requests.</span>
          </div>
          <a
            href={providersHref}
            class="inline-flex shrink-0 items-center gap-0.5 font-medium text-primary no-underline hover:underline"
          >
            Add Provider
            <ChevronRight class="size-3" />
          </a>
        </div>
      {/if}
      <CodeExamplePanel
        languages={[
          { value: 'python', label: 'Python', icon: '/icons/python.svg' },
          { value: 'javascript', label: 'JS', icon: '/icons/javascript.svg' },
          { value: 'curl', label: 'cURL', icon: '/icons/curl.svg' },
        ]}
        activeLanguage={activeGatewayExample}
        code={gatewayCode}
        language={highlightLanguageForGateway(activeGatewayExample)}
        onLanguageChange={(value) => (activeGatewayExample = value as GatewayLanguage)}
        ariaLabel="AI Gateway example language"
      />
    </div>
  {:else}
    <div
      id="quickstart-hooks-panel"
      class="mt-3"
      role="tabpanel"
      aria-labelledby="quickstart-hooks-tab"
    >
      <CodeExamplePanel
        languages={[{ value: 'bash', label: 'Bash', icon: '/icons/terminal.svg' }]}
        activeLanguage="bash"
        code={hooksCode}
        language="shell"
        onLanguageChange={() => {}}
        ariaLabel="Agent hooks example"
      />
      <p class="mt-2 text-caption leading-4 text-muted-foreground">
        Runs `provon setup guard` and `provon setup ingest` to install PreToolUse guard hooks plus
        PostToolUse/Stop trace hooks for detected agents. Each tool call is evaluated against this
        project's guardrails before it runs; matches are recorded as trace evidence.
      </p>
    </div>
  {/if}
</div>
