<script lang="ts">
  import type { Snippet } from 'svelte';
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
  import { apiKeySetupCheck, projectTrafficSetupCheck, type SetupCheck } from './setup-status';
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
    projectActivatedAt = undefined,
    tabRowAction = undefined,
  }: {
    projectId: string;
    apiBaseUrl: string;
    apiKey?: string | null;
    maskedApiKey?: string | null;
    defaultGuide?: QuickstartGuide;
    /** Connection checks to surface on the guide tabs; defaults to API key + first traffic. */
    statusChecks?: SetupCheck[];
    /** When provided, adds a verified "first trace" check to the default status list. */
    projectActivatedAt?: number | null;
    /** Optional action rendered at the far right of the guide tab row. */
    tabRowAction?: Snippet;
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
      ...(projectActivatedAt !== undefined ? [projectTrafficSetupCheck(projectActivatedAt)] : []),
    ],
  );

  const apiSdkCode = $derived(apiSdkExample(activeApiLanguage, { apiBaseUrl, apiKey }));
  const hooksCode = $derived(hooksExample({ projectId, apiBaseUrl, apiKey }));
  const dshCode = $derived(dshExample({ apiBaseUrl, apiKey }));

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
      'inline-flex h-8 min-w-0 items-center gap-1 rounded-full pl-3 pr-1.5 text-label font-medium leading-none transition-colors',
      active
        ? 'bg-foreground/5 text-foreground'
        : 'text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground',
    ].join(' ');
  }

  const guideTabButtonClass =
    'inline-flex h-full min-w-0 items-center gap-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/40';

  const guideOrder: QuickstartGuide[] = ['hooks', 'sdk', 'dsh'];

  function handleTabKeydown(event: KeyboardEvent): void {
    if (
      event.key !== 'ArrowRight' &&
      event.key !== 'ArrowLeft' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return;
    }
    event.preventDefault();
    const index = guideOrder.indexOf(activeGuide);
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? guideOrder.length - 1
          : (index + (event.key === 'ArrowRight' ? 1 : guideOrder.length - 1)) % guideOrder.length;
    const next = guideOrder[nextIndex]!;
    activeGuide = next;
    requestAnimationFrame(() => {
      document.getElementById(`quickstart-${next}-tab`)?.focus();
    });
  }

  const apiLanguageOptions: Array<{ value: ApiSdkLanguage; label: string; icon: string }> = [
    { value: 'sdk-ts', label: 'TypeScript', icon: '/icons/javascript.svg' },
    { value: 'sdk-python', label: 'Python', icon: '/icons/python.svg' },
    { value: 'sdk-go', label: 'Go', icon: '/icons/go.svg' },
  ];
</script>

<div class="space-y-3">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div
      class="flex flex-wrap items-center gap-1"
      role="tablist"
      aria-label="Quickstart guide"
      tabindex="-1"
      onkeydown={handleTabKeydown}
    >
      <div class={guideContainerClass('hooks')}>
        <button
          id="quickstart-hooks-tab"
          type="button"
          role="tab"
          aria-selected={activeGuide === 'hooks'}
          aria-controls="quickstart-hooks-panel"
          tabindex={activeGuide === 'hooks' ? 0 : -1}
          class={guideTabButtonClass}
          onclick={() => (activeGuide = 'hooks')}
        >
          <ShieldCheck class="size-3.5 shrink-0" />
          <span class="min-w-0 truncate">Agent hooks</span>
        </button>
        <SetupStatusHover
          checks={effectiveStatusChecks}
          hint="Checks every tool call against this project's rules before it runs."
        />
      </div>

      <div class={guideContainerClass('sdk')}>
        <button
          id="quickstart-sdk-tab"
          type="button"
          role="tab"
          aria-selected={activeGuide === 'sdk'}
          aria-controls="quickstart-sdk-panel"
          tabindex={activeGuide === 'sdk' ? 0 : -1}
          class={guideTabButtonClass}
          onclick={() => (activeGuide = 'sdk')}
        >
          <Code class="size-3.5 shrink-0" />
          <span class="min-w-0 truncate">SDK</span>
        </button>
        <SetupStatusHover
          checks={effectiveStatusChecks}
          hint="Create a new key in API keys to see the full secret again."
        >
          <div class="mt-2 flex min-w-0 items-center gap-2 rounded-md bg-muted/20 px-2 py-1.5">
            <Code class="size-3.5 shrink-0 text-muted-foreground" />
            <span class="shrink-0 text-caption font-medium text-muted-foreground">Base URL</span>
            <code class="min-w-0 flex-1 truncate font-mono text-caption text-foreground"
              >{apiBaseUrl}</code
            >
            <button
              type="button"
              class="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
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
          tabindex={activeGuide === 'dsh' ? 0 : -1}
          class={guideTabButtonClass}
          onclick={() => (activeGuide = 'dsh')}
        >
          <img src="/icons/deepseek.svg" alt="" class="size-3.5 shrink-0" />
          <span class="min-w-0 truncate">DSH plugin</span>
        </button>
      </div>
    </div>
    {#if tabRowAction}
      <div class="ml-auto flex shrink-0 items-center">{@render tabRowAction()}</div>
    {/if}
  </div>

  {#if activeGuide === 'hooks'}
    <div id="quickstart-hooks-panel" role="tabpanel" aria-labelledby="quickstart-hooks-tab">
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
        Installs hooks for detected agents. Tool calls are checked against your rules and recorded
        in Traces.
      </p>
    </div>
  {:else if activeGuide === 'sdk'}
    <div
      id="quickstart-sdk-panel"
      class="space-y-2.5"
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
        Evaluate each pending tool call and enforce the returned decision.
      </p>
    </div>
  {:else}
    <div
      id="quickstart-dsh-panel"
      class="space-y-2.5"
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
        Guards tool calls in-process and records one trace per turn. Set the API key in Settings →
        Plugins → Provon, restart dsh, and run <code>/provon</code>.
      </p>
    </div>
  {/if}
</div>
