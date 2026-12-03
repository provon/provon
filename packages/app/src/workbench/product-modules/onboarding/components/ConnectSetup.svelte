<script lang="ts">
  import { onDestroy } from 'svelte';
  import { toast } from 'svelte-sonner';
  import Bot from '@lucide/svelte/icons/bot';
  import Check from '@lucide/svelte/icons/check';
  import Copy from '@lucide/svelte/icons/copy';
  import KeyRound from '@lucide/svelte/icons/key-round';
  import Terminal from '@lucide/svelte/icons/terminal';
  import { Button } from '$lib/components/ui/button';
  import * as Tabs from '$lib/components/ui/tabs';
  import { buildAgentSetupPrompt } from '$lib/project-setup/agent-setup-prompt';
  import ProjectSetupGuide from './project-setup/ProjectSetupGuide.svelte';

  let { projectId, gatewayBaseUrl, apiKey = null } = $props<{
    projectId: string;
    gatewayBaseUrl: string;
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

  <Tabs.Root value="agent" class="setup-workspace">
    <Tabs.List class="setup-tabs w-full justify-start" aria-label="Connection method">
      <Tabs.Trigger value="agent" class="gap-1.5 text-label">
        <Bot class="size-3.5" />
        Coding agent
        <span class="recommendation text-caption text-muted-foreground">Recommended</span>
      </Tabs.Trigger>
      <Tabs.Trigger value="manual" class="gap-1.5 text-label">
        <Terminal class="size-3.5" />
        Manual setup
      </Tabs.Trigger>
    </Tabs.List>

    <div class="setup-panels">
      <Tabs.Content value="agent" class="setup-panel agent-panel">
        <div class="agent-intro">
          <div class="flex items-center gap-3">
            <span class="agent-logo-mosaic" aria-hidden="true">
              {#each agentLogos as logo (logo)}
                <img src={logo} alt="" class="size-3.5 object-contain" />
              {/each}
            </span>
            <div class="min-w-0">
              <h2 class="text-body font-semibold text-foreground">Connect with your coding agent</h2>
              <p class="mt-1 text-caption text-muted-foreground">Claude Code, Codex, Cursor, and more</p>
            </div>
          </div>
          <ol class="agent-steps text-label text-muted-foreground">
            <li>Copy the project-specific setup prompt.</li>
            <li>Paste it into your coding agent and follow its setup instructions.</li>
            <li>Run your agent once, then continue to Discover.</li>
          </ol>
          <Button
            type="button"
            variant={copiedPrompt ? 'secondary' : 'default'}
            class="h-9 w-[140px] gap-1.5 text-label"
            onclick={() => void copyPrompt()}
          >
            {#if copiedPrompt}<Check class="size-3.5" />{:else}<Copy class="size-3.5" />{/if}
            {copiedPrompt ? 'Copied' : 'Copy prompt'}
          </Button>
        </div>
      </Tabs.Content>
      <Tabs.Content value="manual" class="setup-panel manual-panel">
        <ProjectSetupGuide {projectId} {gatewayBaseUrl} {apiKey} defaultGuide="hooks" />
      </Tabs.Content>
    </div>
  </Tabs.Root>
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

  .api-key-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 80px;
    align-items: center;
    gap: 12px;
  }

  :global(.setup-workspace) {
    flex: 1;
    min-height: 0;
    gap: 0;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: 16px;
    background: var(--muted);
  }

  :global(.setup-workspace .setup-tabs) {
    height: 40px;
    flex-shrink: 0;
    border-radius: 0;
    border-bottom: 1px solid var(--border);
    padding: 4px;
  }

  .setup-panels {
    flex: 1;
    min-height: 0;
  }

  :global(.setup-workspace .setup-panel) {
    height: 100%;
    margin: 0;
    overflow: auto;
    scrollbar-gutter: stable;
    overscroll-behavior: contain;
  }

  /* The panel owns scrolling, so long code must not create a nested vertical scroller. */
  :global(.setup-workspace .manual-panel pre) {
    max-height: none;
    overflow: visible;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .agent-intro {
    padding: 24px;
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

  .agent-steps {
    margin: 24px 0;
    padding-left: 20px;
    display: grid;
    gap: 12px;
    list-style: decimal;
  }

  @media (max-width: 639.98px) {
    .agent-intro {
      padding: 16px;
    }

    :global(.setup-workspace .recommendation) {
      display: none;
    }
  }
</style>
