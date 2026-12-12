<script lang="ts">
  import { onDestroy } from 'svelte';
  import { toast } from 'svelte-sonner';
  import Check from '@lucide/svelte/icons/check';
  import Copy from '@lucide/svelte/icons/copy';
  import KeyRound from '@lucide/svelte/icons/key-round';
  import { Button } from '$lib/components/ui/button';
  import { buildAgentSetupPrompt } from '$lib/project-setup/agent-setup-prompt';
  import ProjectSetupGuide from './project-setup/ProjectSetupGuide.svelte';

  let {
    projectId,
    gatewayBaseUrl,
    apiBaseUrl,
    apiKey = null,
  } = $props<{
    projectId: string;
    gatewayBaseUrl: string;
    apiBaseUrl: string;
    apiKey?: string | null;
  }>();

  let copiedPrompt = $state(false);
  let apiKeyCopied = $state(false);
  let promptResetTimer: ReturnType<typeof setTimeout> | undefined;
  let keyResetTimer: ReturnType<typeof setTimeout> | undefined;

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
    if (!apiKey) return;
    try {
      await navigator.clipboard.writeText(apiKey);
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
        buildAgentSetupPrompt({ projectId, gatewayBaseUrl, apiKey }),
      );
      copiedPrompt = true;
      if (promptResetTimer) clearTimeout(promptResetTimer);
      promptResetTimer = setTimeout(() => (copiedPrompt = false), 1800);
      toast.success('Setup prompt copied.');
    } catch {
      toast.error('Could not copy the setup prompt.');
    }
  }
</script>

<div class="connect-setup">
  {#if apiKey}
    <div class="api-key-row rounded-md border border-primary/20 bg-primary/5 px-3 py-2">
      <div class="min-w-0">
        <div class="flex items-center gap-1.5">
          <KeyRound class="size-3.5 shrink-0 text-primary" />
          <span class="text-label font-semibold">API key</span>
          <span class="text-caption text-muted-foreground">Shown once · included in setup</span>
        </div>
        <code class="mt-1 block truncate font-mono text-caption text-foreground">{apiKey}</code>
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
  {/if}

  <ProjectSetupGuide {projectId} {apiBaseUrl} {apiKey} defaultGuide="hooks" />

  <div class="agent-prompt-row">
    <span class="agent-logo-mosaic" aria-hidden="true">
      {#each agentLogos as logo (logo)}
        <img src={logo} alt="" class="size-3.5 object-contain" />
      {/each}
    </span>
    <div class="min-w-0 flex-1">
      <p class="text-label font-medium text-foreground">Using Claude Code, Codex, or Cursor?</p>
      <p class="mt-0.5 text-caption leading-4 text-muted-foreground">
        Paste a setup prompt and let your coding agent install the hooks itself.
      </p>
    </div>
    <Button
      type="button"
      variant={copiedPrompt ? 'secondary' : 'outline'}
      class="h-9 shrink-0 gap-1.5 rounded-md px-3 text-label"
      onclick={() => void copyPrompt()}
    >
      {#if copiedPrompt}<Check class="size-3.5" />{:else}<Copy class="size-3.5" />{/if}
      {copiedPrompt ? 'Copied' : 'Copy prompt'}
    </Button>
  </div>
</div>

<style>
  .connect-setup {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 220px;
    flex-shrink: 0;
    gap: 12px;
  }

  /* The onboarding card is narrow: wrap long commands instead of clipping. */
  .connect-setup :global(pre) {
    max-height: none;
    overflow: visible;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .api-key-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 80px;
    align-items: center;
    gap: 12px;
  }

  .agent-prompt-row {
    display: flex;
    align-items: center;
    gap: 12px;
    border: 1px solid var(--border);
    border-radius: 14px;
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
    border-radius: var(--radius-md);
    background: var(--muted);
  }

  @media (max-width: 639.98px) {
    .agent-prompt-row {
      flex-wrap: wrap;
    }
  }
</style>
