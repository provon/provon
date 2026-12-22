<script lang="ts">
  import Monitor from '@lucide/svelte/icons/monitor';
  import Plug from '@lucide/svelte/icons/plug';
  import { Button } from '$lib/components/ui/button';
  import { getDesktopHost } from '$lib/desktop-host';

  const desktopHost = getDesktopHost();

  async function openAgentManager(): Promise<void> {
    if (!desktopHost) return;
    await desktopHost.openAgentManager();
  }
</script>

{#if desktopHost}
  <div class="desktop-agent-row">
    <span class="desktop-agent-icon" aria-hidden="true">
      <Monitor class="size-4" />
    </span>
    <div class="min-w-0 flex-1">
      <span class="block text-label font-medium text-foreground">Agents on This Computer</span>
      <p class="mt-0.5 text-caption leading-4 text-muted-foreground">
        Connect Claude Code, Codex, Cursor, OpenCode, Pi, or DeepSeek Harness on this computer to
        this project. Provon installs the hooks or plugin for you and adds the <code>provon</code>
        command to your shell PATH.
      </p>
    </div>
    <Button
      type="button"
      variant="outline"
      class="h-9 shrink-0 gap-1.5 rounded-md px-3 text-label"
      onclick={() => void openAgentManager()}
    >
      <Plug class="size-3.5" />
      Manage
    </Button>
  </div>
{/if}

<style>
  .desktop-agent-row {
    display: flex;
    align-items: center;
    gap: 12px;
    border: 1px solid var(--border);
    border-radius: 14px;
    background: var(--card);
    padding: 10px 12px;
  }

  .desktop-agent-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    flex-shrink: 0;
    border-radius: 8px;
    background: var(--muted);
    color: var(--muted-foreground);
  }

  @media (max-width: 639.98px) {
    .desktop-agent-row {
      flex-wrap: wrap;
    }
  }
</style>
