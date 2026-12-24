<script lang="ts">
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import Plug from '@lucide/svelte/icons/plug';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import Unplug from '@lucide/svelte/icons/unplug';
  import { Button } from '$lib/components/ui/button';
  import ShellFrame from '../../components/ShellFrame.svelte';
  import ShellStatusIcon from '../../components/ShellStatusIcon.svelte';
  import { AgentManagerModel } from '../../agent-manager-state.svelte';
  import { agentRowPresentations, projectBannerPresentation, agentManagerHint } from '../../agent-manager-view';

  const model = new AgentManagerModel();
  $effect(() => () => model.dispose());

  $effect(() => {
    document.body.dataset.busy = model.busy ? 'true' : 'false';
    return () => {
      delete document.body.dataset.busy;
    };
  });

  const banner = $derived(projectBannerPresentation(model.view, model.failed));
  const rows = $derived(agentRowPresentations(model.view, model.choices, model.locked));
  const hint = $derived(agentManagerHint(model.view, model.busy, model.selected.size, model.choices));
  const messageIcon = $derived(
    model.message?.tone === 'error'
      ? 'circle-alert'
      : model.message?.tone === 'ok'
        ? 'connected'
        : 'info',
  );
</script>

<svelte:head>
  <title>Agents on This Computer · Provon</title>
</svelte:head>

<ShellFrame variant="agents">
  <header class="mb-1.5 flex shrink-0 items-center gap-2.5">
    <h1 class="m-0 shrink-0 text-title font-medium tracking-tight-title whitespace-nowrap">
      Agents on This Computer
    </h1>
    <div
      id="project"
      class="flex min-w-0 items-center gap-1.5 text-label font-medium {banner?.tone === 'project'
        ? 'text-success-muted-foreground'
        : 'font-normal text-muted-foreground'}"
    >
      {#if banner}<ShellStatusIcon name={banner.icon} /><span class="min-w-0 truncate" title={banner.title}>{banner.text}</span>{/if}
    </div>
  </header>

  <div class="relative mb-3 h-4.5 shrink-0">
    <p
      id="hint"
      class="m-0 truncate text-label {model.message ? 'invisible' : ''}"
      role="status"
      aria-live="polite"
    >
      {hint}
    </p>
    <div
      id="message"
      class="message {model.message
        ? `visible flex items-center gap-1.5 text-label font-medium ${model.message.tone === 'error' ? 'text-destructive-muted-foreground' : model.message.tone === 'ok' ? 'text-success-muted-foreground' : 'text-muted-foreground'}`
        : 'hidden'}"
      role="status"
      aria-live="polite"
    >
      {#if model.message}<ShellStatusIcon name={messageIcon} /><span class="min-w-0 truncate" title={model.message.text}>{model.message.text}</span>{/if}
    </div>
  </div>

  {#if model.view?.scanError}
    <p
      class="mb-2 flex shrink-0 items-center gap-1.5 text-label text-destructive-muted-foreground"
      role="status"
      title={model.view.scanError}
    >
      <ShellStatusIcon name="circle-alert" />
      <span class="truncate">Some agents could not be scanned. Refresh to try again.</span>
    </p>
  {/if}

  <div id="agents" class="agents mb-3 min-h-0 flex-1 overflow-y-auto">
    {#if !model.view}
      {#if !model.failed}
        <div class="py-4 text-label text-muted-foreground">Loading agents…</div>
      {/if}
    {:else if rows.length === 0}
      <div class="py-4 text-label text-muted-foreground">
        {model.view.scanError
          ? 'No scan results to display.'
          : 'No supported coding agents found on this computer.'}
      </div>
    {:else}
      {#each rows as row (row.id)}
        <div
          class="agent flex shrink-0 items-center gap-2.5 py-2.5 {row.unavailable ? 'disabled' : ''}"
          data-agent-id={row.id}
        >
          <input
            type="checkbox"
            class="m-0 size-4 shrink-0 cursor-pointer accent-primary disabled:cursor-default disabled:opacity-50"
            checked={model.selected.has(row.id)}
            disabled={row.checkboxDisabled}
            aria-label={`Select ${row.name}`}
            onchange={(event) => model.toggle(row.id, event.currentTarget.checked)}
          />
          {#if row.iconUrl}
            <img
              class="agent-icon size-4 shrink-0 {row.unavailable ? 'opacity-50' : ''}"
              src={row.iconUrl}
              alt=""
              draggable="false"
            />
          {/if}
          <span class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span
              class="name truncate text-body font-medium {row.unavailable
                ? 'text-muted-foreground'
                : 'text-foreground'}"
              title={row.name}>{row.name}</span
            >
            {#if row.meta}
              <span class="meta truncate text-micro text-muted-foreground" title={row.meta}
                >{row.meta}</span
              >
            {/if}
          </span>
          {#if row.editions || row.profiles}
            {@const options = row.editions ?? row.profiles?.map((name) => ({ id: name, label: name })) ?? []}
            {@const value = row.editions ? row.edition : row.profile}
            <span class="relative -my-1 inline-flex shrink-0 items-center">
              <select
                class="{row.editions ? 'edition' : 'profile'} w-auto max-w-36 cursor-pointer appearance-none truncate rounded-full border-0 bg-transparent py-0 pr-6 pl-2 text-caption font-medium text-muted-foreground outline-none hover:bg-foreground/5 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
                value={value ?? ''}
                disabled={model.locked}
                aria-label={`${row.name} ${row.editions ? 'edition' : 'profile'}`}
                onchange={(event) => {
                  const target = event.currentTarget.value;
                  if (row.editions) model.setEdition(row.id, target);
                  else model.setProfile(row.id, target);
                }}
              >
                {#if row.editions && !row.edition}
                  <option value="" disabled selected>Choose edition</option>
                {/if}
                {#each options as option (option.id)}
                  <option value={option.id} selected={option.id === value}>{option.label}</option>
                {/each}
              </select>
              <ChevronDown
                class="pointer-events-none absolute right-1.5 size-3 text-muted-foreground"
                aria-hidden="true"
              />
            </span>
          {/if}
          <span
            class="status {row.status.tone} inline-flex max-w-[55%] shrink-0 items-center gap-1.5 text-caption font-medium {row.status.tone ===
            'ok'
              ? 'text-success-muted-foreground'
              : row.status.tone === 'off'
                ? 'text-muted-foreground'
                : 'text-muted-foreground'}"
            title={row.status.title}
          >
            <ShellStatusIcon name={row.status.icon} /><span class="truncate">{row.status.text}</span>
          </span>
        </div>
      {/each}
    {/if}
  </div>

  <footer class="mt-auto flex shrink-0 items-center gap-2">
    <Button
      id="refresh"
      type="button"
      variant="ghost"
      class="text-muted-foreground"
      aria-label="Refresh agents"
      disabled={model.locked}
      onclick={() => void model.refresh()}
    >
      <RefreshCw class="size-4" aria-hidden="true" />
      Refresh
    </Button>
    <span class="flex-1"></span>
    <Button
      id="disconnect"
      type="button"
      variant="outline"
      disabled={model.disconnectDisabled}
      onclick={() => void model.disconnect()}
    >
      <Unplug class="size-4" aria-hidden="true" />
      Disconnect
    </Button>
    <Button
      id="connect"
      type="button"
      variant="default"
      disabled={model.connectDisabled}
      onclick={() => void model.connect()}
    >
      <Plug class="size-4" aria-hidden="true" />
      Connect
    </Button>
  </footer>
</ShellFrame>
