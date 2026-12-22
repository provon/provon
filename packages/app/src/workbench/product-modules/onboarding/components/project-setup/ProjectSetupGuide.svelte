<script lang="ts">
  import { onDestroy } from 'svelte';
  import { page } from '$app/state';
  import { toast } from 'svelte-sonner';

  import { apiClient } from '$lib/api/browser-client';
  import { getProjectSetupStatus } from '$lib/api/projects';
  import { getDesktopHost } from '$lib/desktop-host';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import Check from '@lucide/svelte/icons/check';
  import Copy from '@lucide/svelte/icons/copy';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import Code from '@lucide/svelte/icons/code';
  import CodeExamplePanel from './CodeExamplePanel.svelte';
  import DesktopAgentAction from './DesktopAgentAction.svelte';
  import SetupStatusHover from './SetupStatusHover.svelte';
  import { apiKeySetupCheck, type SetupCheck } from './setup-status';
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
    statusChecks = undefined,
  }: {
    projectId: string;
    apiBaseUrl: string;
    apiKey?: string | null;
    maskedApiKey?: string | null;
    defaultGuide?: QuickstartGuide;
    /** Connection checks to surface on the guide tabs; defaults to the API key check. */
    statusChecks?: SetupCheck[];
  } = $props();

  const desktopHost = getDesktopHost();
  let loadedMaskedApiKey = $state<string | null>(null);
  let activeGuide = $state<QuickstartGuide>('hooks');
  let activeApiLanguage = $state<ApiSdkLanguage>('sdk-ts');
  let copiedEndpoint = $state<'api' | null>(null);
  let endpointCopyResetTimer: ReturnType<typeof setTimeout> | undefined;
  let statusLoadPromise: Promise<void> | undefined;

  const apiKeysHref = $derived(workspaceProjectRoutes.apiKeys(projectId));
  const effectiveMaskedApiKey = $derived(maskedApiKey ?? loadedMaskedApiKey);
  const effectiveStatusChecks = $derived(
    statusChecks ?? [
      apiKeySetupCheck(effectiveMaskedApiKey, { label: 'API key', href: apiKeysHref }),
    ],
  );

  const apiSdkCode = $derived(apiSdkExample(activeApiLanguage, { apiBaseUrl, apiKey }));
  const hooksCode = $derived(hooksExample({ projectId, apiKey }));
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
      await navigator.clipboard.writeText(apiBaseUrl);
      copiedEndpoint = 'api';
      if (endpointCopyResetTimer) clearTimeout(endpointCopyResetTimer);
      endpointCopyResetTimer = setTimeout(() => {
        copiedEndpoint = null;
      }, 1500);
      toast.success('Base URL copied.');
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
      <SetupStatusHover
        checks={effectiveStatusChecks}
        hint="Guard hooks evaluate each tool call against this project's guardrails before the agent runs it."
      />
    </div>

    <div class={guideContainerClass('sdk')}>
      <button
        id="quickstart-sdk-tab"
        type="button"
        role="tab"
        aria-selected={activeGuide === 'sdk'}
        aria-controls="quickstart-sdk-panel"
        class={guideTabButtonClass}
        onclick={() => (activeGuide = 'sdk')}
      >
        <Code class="size-3.5 shrink-0" />
        <span class="min-w-0 truncate">SDK</span>
      </button>
      <SetupStatusHover
        checks={effectiveStatusChecks}
        hint="Create a new key in API keys if you need the full secret again."
      >
        <div class="mt-2 flex min-w-0 items-center gap-2 rounded-md bg-muted/20 px-2 py-1.5">
          <Code class="size-3.5 shrink-0 text-muted-foreground" />
          <span class="shrink-0 text-caption font-medium text-muted-foreground">Base URL</span>
          <code class="min-w-0 flex-1 truncate font-mono text-caption text-foreground"
            >{apiBaseUrl}</code
          >
          <button
            type="button"
            class="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60"
            aria-label="Copy API base URL"
            onclick={() => void copyEndpoint()}
          >
            {#if copiedEndpoint === 'api'}
              <Check class="size-3" />
            {:else}
              <Copy class="size-3" />
            {/if}
          </button>
        </div>
      </SetupStatusHover>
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
      {#if desktopHost}
        <div class="mb-2.5">
          <DesktopAgentAction />
        </div>
        <p class="mb-1.5 text-caption leading-4 text-muted-foreground">Or install from the terminal</p>
      {/if}
      <CodeExamplePanel
        languages={[{ value: 'bash', label: 'Bash', icon: '/icons/terminal.svg' }]}
        activeLanguage="bash"
        code={hooksCode}
        language="shell"
        onLanguageChange={() => {}}
        ariaLabel="Agent hooks example"
      />
      <p class="mt-2 text-caption leading-4 text-muted-foreground">
        Runs <code>provon hook install</code> to install the unified Agent Hook for detected
        agents: PreToolUse decisions plus PostToolUse/Stop trace capture. Each tool call is
        evaluated against this project's Rules before it runs; decisions and matches are recorded as
        trace evidence for Findings.
      </p>
    </div>
  {:else if activeGuide === 'sdk'}
    <div
      id="quickstart-sdk-panel"
      class="mt-3 space-y-2.5"
      role="tabpanel"
      aria-labelledby="quickstart-sdk-tab"
    >
      <CodeExamplePanel
        languages={apiLanguageOptions}
        activeLanguage={activeApiLanguage}
        code={apiSdkCode}
        language={highlightLanguageForApiSdk(activeApiLanguage)}
        onLanguageChange={(value) => (activeApiLanguage = value as ApiSdkLanguage)}
        ariaLabel="SDK example language"
      />
      <p class="text-caption leading-4 text-muted-foreground">
        Install the official SDK, evaluate each pending tool call, and enforce the returned
        decision. Deterministic rules work without a provider key; model checks need one in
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
