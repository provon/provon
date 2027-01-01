<script lang="ts">
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import { untrack } from 'svelte';
  import type { TaskRunnerView } from '@provon/tasks/tasks';
  import { toast } from 'svelte-sonner';
  import { ApiError } from '$lib/api/errors';
  import { Button } from '$lib/components/ui/button';
  import * as Collapsible from '$lib/components/ui/collapsible';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import { Spinner } from '$lib/components/ui/spinner';
  import { Switch } from '$lib/components/ui/switch';
  import { Textarea } from '$lib/components/ui/textarea';
  import { launchProfileDraft, modelSourceLabel } from '../agent-settings';
  import type { AgentSettingsInventory } from '../agent-settings-inventory.svelte';

  let {
    runner,
    agentLabel,
    canManage,
    inventory,
  }: {
    runner: TaskRunnerView;
    agentLabel: string;
    canManage: boolean;
    inventory: AgentSettingsInventory;
  } = $props();

  const initial = untrack(() => launchProfileDraft(runner.launch_profile));
  let command = $state(initial.command);
  let argumentsText = $state(initial.argumentsText);
  let savedCommand = $state(initial.command);
  let savedArgumentsText = $state(initial.argumentsText);
  let launchOpen = $state(false);
  let modelsOpen = $state(false);
  const dirty = $derived(command !== savedCommand || argumentsText !== savedArgumentsText);
  const savingLaunch = $derived(inventory.savingLaunchProfile === runner.id);
  const checking = $derived(inventory.checkingRunner === runner.id);
  const check = $derived(runner.latest_check);
  const discovery = $derived(runner.capabilities.model_discovery);
  const dateTime = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  function resetDraft(): void {
    command = savedCommand;
    argumentsText = savedArgumentsText;
  }

  function cancelDraft(): void {
    resetDraft();
    launchOpen = false;
  }

  async function saveLaunchProfile(): Promise<void> {
    if (!dirty || savingLaunch || !canManage) return;
    try {
      const updated = await inventory.saveLaunchProfile(runner.id, {
        command: command.length ? command : null,
        arguments_text: argumentsText,
      });
      if (!updated) {
        toast.info('Launch settings saved, but the refreshed profile is unavailable. Refresh before editing again.');
        return;
      }
      const serverDraft = launchProfileDraft(updated.launch_profile);
      savedCommand = serverDraft.command;
      savedArgumentsText = serverDraft.argumentsText;
      command = serverDraft.command;
      argumentsText = serverDraft.argumentsText;
      toast.success(`Launch settings saved for ${agentLabel}.`);
    } catch (error) {
      toast.error(
        error instanceof ApiError
          ? error.message
          : 'Could not save launch settings. Your edits are still here; try again.',
      );
    }
  }

  async function setAccepting(accepting: boolean): Promise<void> {
    if (inventory.savingRunner !== null || inventory.providers.failed || !canManage) return;
    try {
      await inventory.setRunnerAccepting(runner.id, accepting);
    } catch {
      toast.error('Could not update this runner. Try again.');
    }
  }

  async function checkSetup(): Promise<void> {
    if (checking || !canManage) return;
    try {
      await inventory.checkRunnerSetup(runner.id);
    } catch (error) {
      toast.error(
        error instanceof ApiError
          ? error.message
          : 'Could not start the setup check. Try again.',
      );
    }
  }

  function checkStatus(): string {
    if (!check) return 'No setup check yet';
    if (check.status === 'pending' && !runner.online) return 'Waiting for runner';
    if (check.status === 'running') return 'Running';
    if (check.status === 'completed') return 'Completed';
    if (check.status === 'failed') return 'Failed';
    return 'Pending';
  }
</script>

<div class="mt-2 min-w-0 space-y-4 pb-2 pl-7 text-label text-muted-foreground">
  <div class="space-y-1">
    <p>
      {#if runner.agent_version}Version {runner.agent_version} · {/if}
      Last heartbeat <time datetime={new Date(runner.last_seen_at).toISOString()}>{dateTime.format(runner.last_seen_at)}</time>
    </p>
    {#if runner.disconnected_at !== null}
      <p>Disconnected <time datetime={new Date(runner.disconnected_at).toISOString()}>{dateTime.format(runner.disconnected_at)}</time></p>
    {/if}
  </div>

  <div class="flex items-start justify-between gap-4">
    <div class="min-w-0">
      <p class="font-medium text-foreground">Accept new tasks</p>
      <p class="mt-0.5">Controls this runner only. The provider-wide task dispatch setting is unchanged.</p>
    </div>
    <Switch
      bind:checked={() => runner.accepting_tasks, (checked) => void setAccepting(checked)}
      disabled={!canManage || inventory.savingRunner !== null || inventory.providers.failed}
      aria-busy={inventory.savingRunner === runner.id}
      aria-label={`Accept new tasks for ${agentLabel} on ${runner.device_name}`}
    />
  </div>

  <Collapsible.Root bind:open={launchOpen}>
    <Collapsible.Trigger class="group flex w-full items-center gap-1.5 rounded-md py-1 text-left font-medium text-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
      <ChevronRight class="size-3.5 shrink-0 transition-transform group-aria-expanded:rotate-90" aria-hidden="true" />
      Launch settings
    </Collapsible.Trigger>
    <Collapsible.Content>
      <div class="mt-3 space-y-3">
        <p>Applies to new runs. The running process is unaffected.</p>
        <div class="space-y-1.5">
          <Label for={`runner-command-${runner.id}`}>Executable path</Label>
          <Input
            id={`runner-command-${runner.id}`}
            bind:value={command}
            disabled={!canManage || savingLaunch}
            spellcheck="false"
            autocomplete="off"
            placeholder="Use the agent default"
            class="font-mono text-label"
          />
        </div>
        <div class="space-y-1.5">
          <Label for={`runner-arguments-${runner.id}`}>Additional arguments</Label>
          <Textarea
            id={`runner-arguments-${runner.id}`}
            bind:value={argumentsText}
            disabled={!canManage || savingLaunch}
            rows={3}
            spellcheck="false"
            placeholder="No additional arguments"
            class="min-h-20 font-mono text-label"
          />
          <p>Provon parses and validates these arguments when you save. Do not include credentials or other secrets.</p>
        </div>
        {#if !canManage}
          <p>Workspace admins can change launch settings.</p>
        {/if}
        <div class="flex flex-wrap justify-end gap-2">
          <Button size="sm" variant="ghost" disabled={!dirty || savingLaunch} onclick={resetDraft}>Discard changes</Button>
          <Button size="sm" variant="outline" disabled={savingLaunch} onclick={cancelDraft}>Cancel</Button>
          <Button size="sm" disabled={!dirty || savingLaunch || !canManage} aria-busy={savingLaunch} onclick={() => void saveLaunchProfile()}>
            {#if savingLaunch}<Spinner class="size-3.5" />{/if}
            Save launch settings
          </Button>
        </div>
      </div>
    </Collapsible.Content>
  </Collapsible.Root>

  <div class="space-y-2">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <p class="font-medium text-foreground">Setup check</p>
        <p>Checks the executable and model discovery without sending a prompt or creating a task.</p>
      </div>
      <Button size="sm" variant="outline" disabled={!canManage || inventory.checkingRunner !== null} aria-busy={checking} onclick={() => void checkSetup()}>
        {#if checking}<Spinner class="size-3.5" />{/if}
        Check setup
      </Button>
    </div>
    <div aria-live="polite" class="space-y-1">
      <p>
        <span class="font-medium text-foreground">{checkStatus()}</span>
        {#if check}
          · <time datetime={new Date(check.completed_at ?? check.updated_at).toISOString()}>{dateTime.format(check.completed_at ?? check.updated_at)}</time>
        {/if}
      </p>
      {#if check?.result}
        <p class="min-w-0 [overflow-wrap:anywhere]">Checked command: <code class="min-w-0 font-mono text-foreground [overflow-wrap:anywhere]">{check.result.checked_command}</code></p>
        <p>Agent version: {check.result.agent_version ?? 'Not reported'}</p>
        <p>
          Models: {modelSourceLabel(check.result.model_source)}
          {#if check.result.model_reason} · {check.result.model_reason}{/if}
        </p>
      {/if}
      {#if check?.error}
        <p class="min-w-0 text-destructive [overflow-wrap:anywhere]" role="alert">{check.error}</p>
      {/if}
    </div>
  </div>

  <div class="space-y-1.5">
    <p class="font-medium text-foreground">Models</p>
    <p>
      {modelSourceLabel(discovery.source)}
      {#if discovery.reason} · {discovery.reason}{/if}
    </p>
    <p>
      Last setup check: {checkStatus()}{#if check} · {dateTime.format(check.completed_at ?? check.updated_at)}{/if}
    </p>
    {#if runner.capabilities.models.length}
      <Collapsible.Root bind:open={modelsOpen}>
        <Collapsible.Trigger class="flex w-fit items-center gap-1 rounded-md py-1 text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
          <ChevronDown class={`size-3.5 shrink-0 transition-transform ${modelsOpen ? '' : '-rotate-90'}`} aria-hidden="true" />
          {modelsOpen ? 'Hide' : 'Show'} {runner.capabilities.models.length} models
        </Collapsible.Trigger>
        <Collapsible.Content>
          <ul aria-label={`Models for ${agentLabel}`} class="mt-1 space-y-1.5 border-l border-border pl-3">
            {#each runner.capabilities.models as model (model.id)}
              <li class="min-w-0 wrap-break-word">
                <span class="text-foreground">{model.label}</span>
                {#if model.label !== model.id}<code class="ml-1 font-mono">{model.id}</code>{/if}
              </li>
            {/each}
          </ul>
        </Collapsible.Content>
      </Collapsible.Root>
    {:else}
      <p>No models reported.</p>
    {/if}
  </div>
</div>
