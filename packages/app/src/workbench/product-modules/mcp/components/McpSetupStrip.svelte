<script lang="ts">
  import { useMcpConnectionController } from './mcp-connection-context';
  import { mcpServerSetupSteps, type McpSetupStep } from '../mcp-tool-exposure';

  const controller = useMcpConnectionController();

  const steps = $derived(
    controller.canManage
      ? mcpServerSetupSteps(controller.data.server, controller.tools, controller.data.policies)
      : [],
  );

  function handleStep(step: McpSetupStep): void {
    switch (step.id) {
      case 'test':
        void controller.handleTest();
        break;
      case 'credential':
        if (controller.data.credentials.length > 0) {
          document
            .getElementById('credentials')
            ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else {
          controller.openCredential();
        }
        break;
      case 'sync':
        void controller.handleSync();
        break;
      case 'publish':
        document.getElementById('tools')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        break;
      case 'allow':
        document.getElementById('access')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        break;
    }
  }
</script>

{#if steps.length > 0}
  <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5" aria-label="Server setup">
    <span class="text-label font-medium text-muted-foreground">Setup</span>
    {#each steps as step (step.id)}
      <button
        type="button"
        class="inline-flex cursor-pointer items-center gap-1.5 text-label text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        onclick={() => handleStep(step)}
      >
        <span class="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true"></span>
        {step.label}
        <span class="text-foreground">
          · {step.id === 'credential' && controller.data.credentials.length > 0
            ? 'Manage credentials'
            : step.actionLabel}
        </span>
      </button>
    {/each}
  </div>
{/if}
