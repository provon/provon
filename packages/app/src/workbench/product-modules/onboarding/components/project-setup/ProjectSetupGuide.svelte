<script lang="ts">
  import { onDestroy } from 'svelte';
  import { page } from '$app/state';
  import { toast } from 'svelte-sonner';

  import { apiClient } from '$lib/api/browser-client';
  import { getProjectSetupStatus } from '$lib/api/projects';
  import * as HoverCard from '$lib/components/ui/hover-card';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import Check from '@lucide/svelte/icons/check';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Copy from '@lucide/svelte/icons/copy';
  import KeyRound from '@lucide/svelte/icons/key-round';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import Code from '@lucide/svelte/icons/code';
  import CodeExamplePanel from './CodeExamplePanel.svelte';
  import {
    apiSdkExample,
    dshExample,
    hooksExample,
    highlightLanguageForApiSdk,
    type ApiSdkLanguage,
    type QuickstartGuide,
  } from './example-snippets';

  let {
    projectId,
    apiBaseUrl,
    apiKey = null,
    maskedApiKey = null,
    defaultGuide = 'hooks',
  }: {
    projectId: string;
    apiBaseUrl: string;
    apiKey?: string | null;
    maskedApiKey?: string | null;
    defaultGuide?: QuickstartGuide;
  } = $props();

  let loadedMaskedApiKey = $state<string | null>(null);
  let activeGuide = $state<QuickstartGuide>('hooks');
  let activeApiLanguage = $state<ApiSdkLanguage>('sdk-ts');
  let copiedEndpoint = $state<'api' | null>(null);
  let endpointCopyResetTimer: ReturnType<typeof setTimeout> | undefined;
  let statusLoadPromise: Promise<void> | undefined;

  const apiKeysHref = $derived(workspaceProjectRoutes.apiKeys(projectId));
  const effectiveMaskedApiKey = $derived(maskedApiKey ?? loadedMaskedApiKey);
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

  const apiSdkCode = $derived(apiSdkExample(activeApiLanguage, { apiBaseUrl, apiKey }));
  const hooksCode = $derived(hooksExample());
  const dshCode = $derived(dshExample(apiKey));

  $effect(() => {
    activeGuide = page.url.pathname.includes('/traces') ? 'hooks' : defaultGuide;
    void loadSetupStatus();
  });

  function loadSetupStatus(): Promise<void> {
    if (statusLoadPromise) return statusLoadPromise;
    if (maskedApiKey !== null) {
      return Promise.resolve();
    }
    statusLoadPromise = getProjectSetupStatus(apiClient.withProject(projectId))
      .then((status) => {
        loadedMaskedApiKey = status.maskedApiKey;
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
      await navigator.clipboard.writeText(`${apiBaseUrl}/v1`);
      copiedEndpoint = 'api';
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

  const apiLanguageOptions: Array<{ value: ApiSdkLanguage; label: string; icon: string }> = [
    { value: 'sdk-ts', label: 'TypeScript', icon: '/icons/javascript.svg' },
    { value: 'sdk-python', label: 'Python SDK', icon: '/icons/python.svg' },
    { value: 'curl', label: 'cURL', icon: '/icons/curl.svg' },
  ];
</script>

<div class="rounded-md bg-muted/10 p-2.5">
  <div class="flex items-center gap-0.5" role="tablist" aria-label="Quickstart guide">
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
        <span class="min-w-0 truncate">Agent hooks</span>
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

    <div class={guideContainerClass('api-sdk')}>
      <button
        id="quickstart-api-sdk-tab"
        type="button"
        role="tab"
        aria-selected={activeGuide === 'api-sdk'}
        aria-controls="quickstart-api-sdk-panel"
        class={guideTabButtonClass}
        onclick={() => (activeGuide = 'api-sdk')}
      >
        <Code class="size-3.5 shrink-0" />
        <span class="min-w-0 truncate">HTTP API &amp; SDK</span>
      </button>
      <HoverCard.Root openDelay={120} closeDelay={160}>
        <HoverCard.Trigger
          class={`block size-1.5 shrink-0 rounded-full ${apiKeyDotClass}`}
          aria-label={`Guard API status: ${apiKeyStatus}`}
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
          <div class="mt-2 flex min-w-0 items-center gap-2 rounded-md bg-muted/20 px-2 py-1.5">
            <Code class="size-3.5 shrink-0 text-muted-foreground" />
            <span class="shrink-0 text-caption font-medium text-muted-foreground">Endpoint</span>
            <code class="min-w-0 flex-1 truncate font-mono text-caption text-foreground"
              >{apiBaseUrl}/v1</code
            >
            <button
              type="button"
              class="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60"
              aria-label="Copy Guard API endpoint"
              onclick={() => void copyEndpoint()}
            >
              {#if copiedEndpoint === 'api'}
                <Check class="size-3" />
              {:else}
                <Copy class="size-3" />
              {/if}
            </button>
          </div>
        </HoverCard.Content>
      </HoverCard.Root>
    </div>

    <div class={guideContainerClass('dsh')}>
      <button
        id="quickstart-dsh-tab"
        type="button"
        role="tab"
        aria-selected={activeGuide === 'dsh'}
        aria-controls="quickstart-dsh-panel"
        class={guideTabButtonClass}
        onclick={() => (activeGuide = 'dsh')}
      >
        <img src="/icons/deepseek.svg" alt="" class="size-3.5 shrink-0" />
        <span class="min-w-0 truncate">DSH plugin</span>
      </button>
    </div>
  </div>

  {#if activeGuide === 'hooks'}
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
        Runs <code>provon setup guard</code> and <code>provon setup ingest</code> to install
        PreToolUse guard hooks plus PostToolUse/Stop trace hooks for detected agents. Each tool
        call is evaluated against this project's guardrails before it runs; matches are recorded as
        trace evidence.
      </p>
    </div>
  {:else if activeGuide === 'api-sdk'}
    <div
      id="quickstart-api-sdk-panel"
      class="mt-3 space-y-2.5"
      role="tabpanel"
      aria-labelledby="quickstart-api-sdk-tab"
    >
      <CodeExamplePanel
        languages={apiLanguageOptions}
        activeLanguage={activeApiLanguage}
        code={apiSdkCode}
        language={highlightLanguageForApiSdk(activeApiLanguage)}
        onLanguageChange={(value) => (activeApiLanguage = value as ApiSdkLanguage)}
        ariaLabel="Guard API & SDK example language"
      />
      <p class="text-caption leading-4 text-muted-foreground">
        Send the pending tool call to <code>POST /v1/guardrails/evaluate</code> and enforce the
        returned decision. Deterministic rules work without a provider key; model checks need one in
        Settings → Models.
      </p>
    </div>
  {:else}
    <div
      id="quickstart-dsh-panel"
      class="mt-3 space-y-2.5"
      role="tabpanel"
      aria-labelledby="quickstart-dsh-tab"
    >
      <CodeExamplePanel
        languages={[{ value: 'bash', label: 'Bash', icon: '/icons/terminal.svg' }]}
        activeLanguage="bash"
        code={dshCode}
        language="shell"
        onLanguageChange={() => {}}
        ariaLabel="DeepSeek Harness install example"
      />
      <p class="text-caption leading-4 text-muted-foreground">
        The <code>@provon/dsh</code> cordis bundle guards tool calls in-process and records one
        trace per turn from DeepSeek Harness session events. Set the project API key in Settings →
        Plugins → Provon (or <code>PROVON_API_KEY</code>), restart dsh, then run
        <code>/provon</code> to verify the connection.
      </p>
    </div>
  {/if}
</div>
