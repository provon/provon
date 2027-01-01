<script lang="ts">
  import { onDestroy } from 'svelte';
  import { toast } from 'svelte-sonner';
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import Copy from '@lucide/svelte/icons/copy';
  import KeyRound from '@lucide/svelte/icons/key-round';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import { Button } from '$lib/components/ui/button';
  import { apiClient } from '$lib/api/browser-client';
  import { createProjectApiKey } from '$lib/api/project-api-keys';
  import { getDesktopHost } from '$lib/desktop-host';
  import { buildAgentSetupPrompt } from '$lib/project-setup/agent-setup-prompt';
  import DesktopConnectSetup from './DesktopConnectSetup.svelte';
  import ProjectSetupGuide from './project-setup/ProjectSetupGuide.svelte';

  let {
    projectId,
    organizationId,
    gatewayBaseUrl,
    apiBaseUrl,
    apiKey = null,
    projectActivatedAt,
    onApiKeyCreated,
  } = $props<{
    projectId: string;
    organizationId: string;
    gatewayBaseUrl: string;
    apiBaseUrl: string;
    apiKey?: string | null;
    projectActivatedAt?: number | null;
    onApiKeyCreated?: (apiKey: string) => void;
  }>();

  const desktopHost = getDesktopHost();
  const desktopAgentManager = desktopHost?.agentManager ?? null;
  let copiedPrompt = $state(false);
  let apiKeyCopied = $state(false);
  let createdApiKey = $state<string | null>(null);
  let creatingApiKey = $state(false);
  let apiKeyCreateError = $state<string | null>(null);
  let promptResetTimer: ReturnType<typeof setTimeout> | undefined;
  let keyResetTimer: ReturnType<typeof setTimeout> | undefined;
  const effectiveApiKey = $derived(apiKey ?? createdApiKey);

  const agentLogos = [
    '/icons/claudecode.svg',
    '/icons/codex.svg',
    '/icons/cursor.svg',
    '/icons/github-copilot.svg',
  ];

  onDestroy(() => {
    if (promptResetTimer) clearTimeout(promptResetTimer);
    if (keyResetTimer) clearTimeout(keyResetTimer);
  });

  async function copyApiKey(): Promise<void> {
    if (!effectiveApiKey) return;
    try {
      await navigator.clipboard.writeText(effectiveApiKey);
      apiKeyCopied = true;
      if (keyResetTimer) clearTimeout(keyResetTimer);
      keyResetTimer = setTimeout(() => (apiKeyCopied = false), 1800);
      toast.success('API key copied.');
    } catch {
      toast.error('Could not copy the API key.');
    }
  }

  async function copyPrompt(): Promise<void> {
    try {
      await navigator.clipboard.writeText(
        buildAgentSetupPrompt({ projectId, gatewayBaseUrl, apiKey: effectiveApiKey }),
      );
      copiedPrompt = true;
      if (promptResetTimer) clearTimeout(promptResetTimer);
      promptResetTimer = setTimeout(() => (copiedPrompt = false), 1800);
      toast.success('Setup prompt copied.');
    } catch {
      toast.error('Could not copy the setup prompt.');
    }
  }

  async function createApiKey(): Promise<void> {
    if (creatingApiKey) return;
    creatingApiKey = true;
    apiKeyCreateError = null;
    try {
      const created = await createProjectApiKey(apiClient.withProject(projectId), {
        name: 'Onboarding API key',
      });
      createdApiKey = created.secretKey;
      onApiKeyCreated?.(created.secretKey);
      toast.success('API key created.');
    } catch (error) {
      apiKeyCreateError =
        error instanceof Error ? error.message : 'Could not create an API key.';
    } finally {
      creatingApiKey = false;
    }
  }
</script>

{#snippet setupPanel()}
  {#if effectiveApiKey}
    <div class="api-key-row rounded-lg border border-primary/20 bg-primary/5 px-3 py-2">
      <div class="min-w-0">
        <div class="flex items-center gap-1.5">
          <KeyRound class="size-3.5 shrink-0 text-primary" />
          <span class="text-label font-medium">API key</span>
          <span class="text-caption text-muted-foreground">Shown once · included in setup</span>
        </div>
        <code class="mt-1 block truncate font-mono text-caption text-foreground">{effectiveApiKey}</code>
      </div>
      <Button
        type="button"
        variant="ghost"
        class="h-8 w-20 shrink-0 gap-1.5 px-2 text-label"
        aria-label="Copy API key"
        onclick={() => void copyApiKey()}
      >
        {#if apiKeyCopied}<Check class="size-3.5 text-primary" />{:else}<Copy class="size-3.5" />{/if}
        {apiKeyCopied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  {:else}
    <div class="api-key-row rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
      <div class="flex min-w-0 items-start gap-1.5">
        <KeyRound class="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <div class="min-w-0">
          <span class="text-label font-medium text-foreground">API key not shown</span>
          <p class="mt-0.5 text-caption leading-4 text-muted-foreground">
            One-time keys can't be shown again after a reload or leaving this step. Create a new key
            to fill the snippets below.
          </p>
          {#if apiKeyCreateError}
            <p class="mt-1 text-caption text-destructive" role="alert">{apiKeyCreateError}</p>
          {/if}
        </div>
      </div>
      <Button
        type="button"
        variant="outline"
        class="h-8 shrink-0 gap-1.5 px-2.5 text-label"
        disabled={creatingApiKey}
        aria-busy={creatingApiKey}
        onclick={() => void createApiKey()}
      >
        {#if creatingApiKey}
          <LoaderCircle class="size-3.5 animate-spin" />
          Creating…
        {:else}
          <KeyRound class="size-3.5" />
          Create key
        {/if}
      </Button>
    </div>
  {/if}

  <ProjectSetupGuide
    {projectId}
    {apiBaseUrl}
    apiKey={effectiveApiKey}
    {projectActivatedAt}
    defaultGuide="hooks"
  />
{/snippet}

<div class="connect-setup">
  {#if desktopAgentManager}
    <DesktopConnectSetup {organizationId} manager={desktopAgentManager} />

    <details class="group terminal-setup">
      <summary
        class="inline-flex w-full cursor-pointer list-none items-center gap-1 text-label font-medium text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden"
      >
        <ChevronDown class="size-3.5 transition-transform group-open:rotate-180" aria-hidden="true" />
        Install from the terminal or use an API key
      </summary>
      <div class="mt-3 flex flex-col gap-3">
        {@render setupPanel()}
      </div>
    </details>
  {:else}
    {@render setupPanel()}

    {#if !desktopHost}
      <div class="agent-prompt-row">
        <span class="agent-logo-mosaic" aria-hidden="true">
          {#each agentLogos as logo (logo)}
            <img src={logo} alt="" class="size-3.5 object-contain" />
          {/each}
        </span>
        <div class="min-w-0 flex-1">
          <p class="text-label font-medium text-foreground">Install with your coding agent</p>
          <p class="mt-0.5 text-caption leading-4 text-muted-foreground">
            Paste a setup prompt and let your agent choose an integration path.
          </p>
        </div>
        <Button
          type="button"
          variant={copiedPrompt ? 'secondary' : 'outline'}
          class="h-9 shrink-0 gap-1.5 px-3 text-label"
          onclick={() => void copyPrompt()}
        >
          {#if copiedPrompt}<Check class="size-3.5" />{:else}<Copy class="size-3.5" />{/if}
          {copiedPrompt ? 'Copied' : 'Copy prompt'}
        </Button>
      </div>
    {/if}
  {/if}
</div>

<style>
  .connect-setup {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    flex-shrink: 0;
    gap: 12px;
  }

  .terminal-setup {
    border: 1px solid color-mix(in oklab, var(--border) 60%, transparent);
    border-radius: var(--radius-xl);
    background: var(--card);
    padding: 12px 14px;
  }

  .api-key-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 12px;
  }

  .agent-prompt-row {
    display: flex;
    align-items: center;
    gap: 12px;
    border: 1px solid color-mix(in oklab, var(--border) 60%, transparent);
    border-radius: var(--radius-xl);
    background: var(--card);
    padding: 12px 14px;
  }

  .agent-logo-mosaic {
    display: grid;
    width: 40px;
    height: 40px;
    flex-shrink: 0;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    place-items: center;
    gap: 2px;
    padding: 3px;
    border-radius: var(--radius-lg);
    background: var(--muted);
  }

  :global(.dark) .agent-logo-mosaic {
    background: #fff;
  }

  @media (max-width: 639.98px) {
    .agent-prompt-row {
      flex-wrap: wrap;
    }
  }
</style>
