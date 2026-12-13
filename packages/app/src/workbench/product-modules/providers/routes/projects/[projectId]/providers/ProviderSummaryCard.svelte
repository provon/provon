<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import DetailSummary from '$lib/components/shell/DetailSummary.svelte';
  import type { GatewayProviderOption } from '$lib/gateway/provider-catalog';
  import ListChecks from '@lucide/svelte/icons/list-checks';

  let {
    provider,
    providersHref,
    gatewayEnabled,
    keyCount = 0,
    readyKeyCount = 0,
    modelCount = 0,
    modelsLabel,
    managed = false,
    decisionProvider = false,
    backLabel = 'Back to providers',
    playgroundHref,
    onBack,
    onOpenPlayground,
  } = $props<{
    provider: GatewayProviderOption;
    providersHref: string;
    gatewayEnabled: boolean;
    keyCount?: number;
    readyKeyCount?: number;
    modelCount?: number;
    /** Overrides the default "N models" metadata text. */
    modelsLabel?: string;
    /** Operator-managed: always connected, no keys to configure. */
    managed?: boolean;
    /** Decision-only provider: routing is not part of its configuration surface. */
    decisionProvider?: boolean;
    backLabel?: string;
    playgroundHref?: string;
    /** In-overlay drill-in callbacks; when set they replace href navigation. */
    onBack?: () => void;
    onOpenPlayground?: () => void;
  }>();

  const routingReady = $derived(managed || readyKeyCount > 0);
  const keyStatusLabel = $derived(
    keyCount > 0 ? `${readyKeyCount}/${keyCount} keys ready` : 'No keys',
  );
  const routingStatusLabel = $derived(
    !gatewayEnabled && routingReady
      ? 'API paused'
      : routingReady
        ? decisionProvider
          ? 'Decision ready'
          : 'Routing ready'
        : decisionProvider
          ? 'Needs key'
          : 'Routing pending',
  );
  const routingStatusDotClass = $derived(
    !gatewayEnabled ? 'bg-muted-foreground/40' : routingReady ? 'bg-success' : 'bg-warning',
  );
  const resolvedModelsLabel = $derived(
    modelsLabel ?? `${modelCount} ${modelCount === 1 ? 'model' : 'models'}`,
  );
</script>

<DetailSummary
  title={provider.label}
  backHref={providersHref}
  {backLabel}
  {onBack}
>
  {#snippet icon()}
    <img class="size-5" src={provider.iconHref} alt="" aria-hidden="true" />
  {/snippet}
  {#snippet badges()}
    <span class="inline-flex items-center gap-1.5 text-caption text-muted-foreground">
      <span class="size-1.5 rounded-full {routingStatusDotClass}"></span>
      {routingStatusLabel}
    </span>
  {/snippet}
  {#snippet metadata()}
    {#if managed}
      <span>{resolvedModelsLabel}</span>
    {:else}
      <span>{keyStatusLabel}</span>
      <span aria-hidden="true">·</span>
      <span>{resolvedModelsLabel}</span>
    {/if}
  {/snippet}
  {#snippet actions()}
    {#if onOpenPlayground}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        class="h-8 justify-center gap-1.5 rounded-full px-3 text-label font-medium text-muted-foreground shadow-none hover:bg-muted/60 hover:text-foreground max-sm:hidden"
        onclick={onOpenPlayground}
      >
        <ListChecks class="size-3.5" />
        Decision playground
      </Button>
    {:else if playgroundHref}
      <Button
        href={playgroundHref}
        variant="ghost"
        size="sm"
        class="h-8 justify-center gap-1.5 rounded-full px-3 text-label font-medium text-muted-foreground shadow-none hover:bg-muted/60 hover:text-foreground max-sm:hidden"
      >
        <ListChecks class="size-3.5" />
        Decision playground
      </Button>
    {/if}
  {/snippet}
</DetailSummary>
