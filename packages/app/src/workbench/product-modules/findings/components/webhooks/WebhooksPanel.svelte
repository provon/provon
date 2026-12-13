<script lang="ts">
  import { toast } from 'svelte-sonner';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import Check from '@lucide/svelte/icons/check';
  import Copy from '@lucide/svelte/icons/copy';
  import History from '@lucide/svelte/icons/history';
  import Pencil from '@lucide/svelte/icons/pencil';
  import Plus from '@lucide/svelte/icons/plus';
  import RotateCw from '@lucide/svelte/icons/rotate-cw';
  import Send from '@lucide/svelte/icons/send';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import Webhook from '@lucide/svelte/icons/webhook';
  import { Badge } from '$lib/components/ui/badge';
  import { Button } from '$lib/components/ui/button';
  import { Switch } from '$lib/components/ui/switch';
  import { apiClient } from '$lib/api/browser-client';
  import {
    deleteWebhook,
    listWebhookDeliveries,
    listWebhooks,
    retryWebhookDelivery,
    rotateWebhookSecret,
    testWebhook,
    updateWebhook,
    type WebhookDelivery,
    type WebhookEndpoint,
  } from '$lib/api/webhooks';
  import {
    absoluteTime,
    deliveryStatusBadgeVariant,
    deliveryStatusLabel,
    eventLabel,
    relativeTime,
  } from './webhooks-view-model';

  let {
    projectId,
    onBack,
    onRequestForm,
  }: {
    projectId: string;
    onBack: () => void;
    /** Open the create/edit popup; null means create. */
    onRequestForm: (endpoint: WebhookEndpoint | null) => void;
  } = $props();

  const client = $derived(apiClient.withProject(projectId));

  type Mode = 'list' | 'secret' | 'deliveries';
  let mode = $state<Mode>('list');

  let webhooks = $state<WebhookEndpoint[]>([]);
  let loadError = $state<string | null>(null);
  let loading = $state(false);

  // One-time secret reveal (rotate).
  let revealedSecret = $state<string | null>(null);
  let copied = $state(false);

  // Inline delete confirmation.
  let confirmDeleteId = $state<string | null>(null);
  let deleting = $state(false);

  // Delivery history.
  let deliveriesEndpoint = $state<WebhookEndpoint | null>(null);
  let deliveries = $state<WebhookDelivery[]>([]);
  let deliveriesLoading = $state(false);
  let busyId = $state<string | null>(null);

  $effect(() => {
    void refresh();
  });

  async function refresh(): Promise<void> {
    loading = true;
    try {
      const view = await listWebhooks(client);
      webhooks = view.webhooks;
      loadError = null;
    } catch (error) {
      loadError = error instanceof Error ? error.message : 'Could not load webhooks.';
    } finally {
      loading = false;
    }
  }

  function back(): void {
    if (mode === 'secret') {
      revealedSecret = null;
      copied = false;
      mode = 'list';
      void refresh();
      return;
    }
    if (mode === 'deliveries') {
      mode = 'list';
      return;
    }
    onBack();
  }

  function openCreate(): void {
    onRequestForm(null);
  }

  function openEdit(endpoint: WebhookEndpoint): void {
    onRequestForm(endpoint);
  }

  async function toggleEnabled(endpoint: WebhookEndpoint, enabled: boolean): Promise<void> {
    busyId = endpoint.id;
    try {
      await updateWebhook(client, endpoint.id, { enabled });
      await refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not update webhook.');
    } finally {
      busyId = null;
    }
  }

  async function sendTest(endpoint: WebhookEndpoint): Promise<void> {
    busyId = endpoint.id;
    try {
      const result = await testWebhook(client, endpoint.id);
      if (result.ok) {
        toast.success(`Test delivered${result.statusCode ? ` (HTTP ${result.statusCode})` : ''}`);
      } else {
        toast.error(`Test failed${result.statusCode ? ` (HTTP ${result.statusCode})` : ''}`);
      }
      await refresh();
      if (deliveriesEndpoint?.id === endpoint.id) await loadDeliveries(endpoint);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not send test.');
    } finally {
      busyId = null;
    }
  }

  async function rotateSecret(endpoint: WebhookEndpoint): Promise<void> {
    busyId = endpoint.id;
    try {
      const result = await rotateWebhookSecret(client, endpoint.id);
      revealedSecret = result.webhook.signingSecret ?? null;
      copied = false;
      mode = 'secret';
      await refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not rotate secret.');
    } finally {
      busyId = null;
    }
  }

  async function confirmDelete(): Promise<void> {
    if (!confirmDeleteId) return;
    deleting = true;
    try {
      await deleteWebhook(client, confirmDeleteId);
      toast.success('Webhook deleted');
      confirmDeleteId = null;
      await refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not delete webhook.');
    } finally {
      deleting = false;
    }
  }

  async function loadDeliveries(endpoint: WebhookEndpoint): Promise<void> {
    deliveriesEndpoint = endpoint;
    deliveriesLoading = true;
    deliveries = [];
    try {
      const view = await listWebhookDeliveries(client, endpoint.id);
      deliveries = view.deliveries;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not load deliveries.');
    } finally {
      deliveriesLoading = false;
    }
  }

  async function openDeliveries(endpoint: WebhookEndpoint): Promise<void> {
    mode = 'deliveries';
    await loadDeliveries(endpoint);
  }

  async function retryDelivery(delivery: WebhookDelivery): Promise<void> {
    if (!deliveriesEndpoint) return;
    busyId = delivery.id;
    try {
      await retryWebhookDelivery(client, deliveriesEndpoint.id, delivery.id);
      toast.success('Delivery requeued');
      await loadDeliveries(deliveriesEndpoint);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not retry delivery.');
    } finally {
      busyId = null;
    }
  }

  async function copySecret(): Promise<void> {
    if (!revealedSecret) return;
    try {
      await navigator.clipboard.writeText(revealedSecret);
      copied = true;
      toast.success('Signing secret copied');
    } catch {
      toast.error('Clipboard unavailable. Select and copy the secret manually.');
    }
  }

  const headerTitle = $derived(
    mode === 'secret'
      ? 'Signing secret'
      : mode === 'deliveries'
        ? 'Deliveries'
        : 'Webhooks',
  );
</script>

<div class="flex max-h-[min(70vh,600px)] min-h-0 flex-col">
  <div class="flex shrink-0 items-center gap-0.5 py-2 pl-1.5 pr-2.5">
    <Button
      variant="ghost"
      size="icon-sm"
      onclick={back}
      aria-label={mode === 'list' ? 'Back to issue trackers' : 'Back'}
    >
      <ArrowLeft />
    </Button>
    <div class="min-w-0 flex-1 truncate text-label font-semibold text-foreground">
      {headerTitle}
    </div>
    {#if mode === 'list'}
      <Button size="sm" class="h-7" onclick={openCreate}>
        <Plus />
        Add endpoint
      </Button>
    {/if}
  </div>

  {#if mode === 'list'}
    <div class="min-h-0 flex-1 overflow-y-auto px-2.5 py-2.5">
      {#if loadError}
        <div class="flex items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive-muted/40 px-3 py-2 text-caption text-destructive">
          <span class="min-w-0">{loadError}</span>
          <Button variant="ghost" size="xs" class="shrink-0" onclick={refresh}>Retry</Button>
        </div>
      {:else if webhooks.length === 0 && !loading}
        <div class="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border px-4 py-7 text-center">
          <span class="flex size-9 items-center justify-center rounded-full bg-muted">
            <Webhook class="size-4 text-muted-foreground" />
          </span>
          <div class="text-label font-semibold text-foreground">No endpoints</div>
          <p class="max-w-[260px] text-caption leading-relaxed text-muted-foreground">
            Get notified when findings are created or updated.
          </p>
          <Button size="sm" class="mt-1 h-8" onclick={openCreate}>
            <Plus />
            Add endpoint
          </Button>
        </div>
      {:else}
        <div class="flex flex-col gap-2">
          {#each webhooks as endpoint (endpoint.id)}
            <article class="rounded-lg border border-border bg-card p-2.5">
              <div class="flex items-start gap-2">
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-1.5">
                    <span class="truncate text-label font-semibold text-foreground">
                      {endpoint.name}
                    </span>
                    {#if !endpoint.enabled}
                      <Badge variant="secondary" class="h-4 shrink-0 px-1 text-micro font-normal">
                        Paused
                      </Badge>
                    {/if}
                  </div>
                  <code class="mt-0.5 block truncate font-mono text-micro text-muted-foreground">
                    {endpoint.url}
                  </code>
                </div>
                <Switch
                  checked={endpoint.enabled}
                  disabled={busyId === endpoint.id}
                  aria-label={`Enable ${endpoint.name}`}
                  onCheckedChange={(checked) => toggleEnabled(endpoint, checked)}
                />
              </div>

              <div class="mt-1.5 flex flex-wrap gap-1">
                {#each endpoint.events as event (event)}
                  <Badge variant="outline" class="h-4 px-1.5 text-micro font-normal">
                    {eventLabel(event)}
                  </Badge>
                {/each}
              </div>

              {#if confirmDeleteId === endpoint.id}
                <div
                  class="mt-2 flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive-muted/40 px-2 py-1.5"
                >
                  <span class="min-w-0 flex-1 text-caption text-foreground">Delete this endpoint?</span>
                  <Button
                    variant="ghost"
                    size="xs"
                    onclick={() => (confirmDeleteId = null)}
                    disabled={deleting}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="destructive"
                    size="xs"
                    onclick={confirmDelete}
                    disabled={deleting}
                  >
                    {deleting ? 'Deleting…' : 'Delete'}
                  </Button>
                </div>
              {:else}
                <div class="mt-1.5 flex items-center gap-0.5">
                  <span
                    class="min-w-0 flex-1 truncate pr-1 text-micro text-muted-foreground"
                    title={endpoint.lastTestedAt ? absoluteTime(endpoint.lastTestedAt) : undefined}
                  >
                    {endpoint.lastTestedAt
                      ? `Tested ${relativeTime(endpoint.lastTestedAt)}`
                      : 'Not tested yet'}
                  </span>
                  <Button
                    variant="outline"
                    size="xs"
                    class="shrink-0"
                    disabled={busyId === endpoint.id}
                    onclick={() => sendTest(endpoint)}
                  >
                    <Send />
                    Test
                  </Button>
                  <Button
                    variant="ghost"
                    size="xs"
                    class="shrink-0"
                    onclick={() => openDeliveries(endpoint)}
                  >
                    <History />
                    History
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    class="shrink-0"
                    aria-label={`Edit ${endpoint.name}`}
                    title="Edit"
                    onclick={() => openEdit(endpoint)}
                  >
                    <Pencil />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    class="shrink-0"
                    aria-label={`Rotate secret for ${endpoint.name}`}
                    title="Rotate secret"
                    disabled={busyId === endpoint.id}
                    onclick={() => rotateSecret(endpoint)}
                  >
                    <RotateCw />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    class="shrink-0 text-destructive hover:text-destructive"
                    aria-label={`Delete ${endpoint.name}`}
                    title="Delete"
                    onclick={() => (confirmDeleteId = endpoint.id)}
                  >
                    <Trash2 />
                  </Button>
                </div>
              {/if}
            </article>
          {/each}
        </div>
      {/if}

      {#if webhooks.length > 0 && !loadError}
        <p class="mt-2.5 text-micro leading-relaxed text-muted-foreground">
          Signed with Standard Webhooks HMAC and retried automatically.
        </p>
      {/if}
    </div>
  {:else if mode === 'secret'}
    <div class="flex min-h-0 flex-1 flex-col">
      <div class="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3">
        <p class="text-caption leading-relaxed text-muted-foreground">
          Copy the signing secret now. It is stored sealed and cannot be shown again.
        </p>
        <button
          type="button"
          onclick={copySecret}
          class="flex w-full items-center gap-2 rounded-md border border-border bg-muted/40 p-2.5 text-left"
          aria-label="Copy signing secret"
        >
          <code class="min-w-0 flex-1 break-all font-mono text-caption">{revealedSecret}</code>
          {#if copied}
            <Check class="size-4 shrink-0 text-success" />
          {:else}
            <Copy class="size-4 shrink-0 text-muted-foreground" />
          {/if}
        </button>
      </div>
      <div class="flex shrink-0 justify-end px-3 pb-2.5 pt-1">
        <Button size="sm" class="h-8" onclick={back}>Done</Button>
      </div>
    </div>
  {:else}
    <div class="flex min-h-0 flex-1 flex-col">
      <div class="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-2.5 py-2.5">
        {#if deliveriesLoading}
          <p class="py-8 text-center text-caption text-muted-foreground">Loading…</p>
        {:else if deliveries.length === 0}
          <p class="py-8 text-center text-caption text-muted-foreground">
            No deliveries yet. Send a test event.
          </p>
        {:else}
          {#each deliveries as delivery (delivery.id)}
            <article class="rounded-md border border-border px-2.5 py-2">
              <div class="flex items-center justify-between gap-2">
                <span class="truncate text-caption font-medium text-foreground">
                  {eventLabel(delivery.eventType)}
                </span>
                <Badge variant={deliveryStatusBadgeVariant(delivery.status)} class="shrink-0">
                  {deliveryStatusLabel(delivery.status, delivery.attempts)}
                </Badge>
              </div>
              <div
                class="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-micro text-muted-foreground tabular-nums"
                title={absoluteTime(delivery.createdAt)}
              >
                <span>{relativeTime(delivery.createdAt)}</span>
                <span aria-hidden="true">·</span>
                <span>{delivery.attempts}/{delivery.maxAttempts} tries</span>
                {#if delivery.lastStatusCode}
                  <span aria-hidden="true">·</span>
                  <span>{delivery.lastStatusCode}</span>
                {/if}
              </div>
              {#if delivery.lastError}
                <p class="mt-1 truncate text-micro text-destructive" title={delivery.lastError}>
                  {delivery.lastError}
                </p>
              {/if}
              {#if delivery.status === 'failed'}
                <div class="mt-1 flex justify-end">
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={busyId === delivery.id}
                    onclick={() => retryDelivery(delivery)}
                  >
                    Retry
                  </Button>
                </div>
              {/if}
            </article>
          {/each}
        {/if}
      </div>
      <div class="flex shrink-0 items-center justify-between gap-2 px-3 pb-2.5 pt-1">
        <Button
          variant="outline"
          size="sm"
          class="h-8"
          disabled={!deliveriesEndpoint || busyId === deliveriesEndpoint?.id}
          onclick={() => deliveriesEndpoint && sendTest(deliveriesEndpoint)}
        >
          <Send />
          Send test
        </Button>
        <Button size="sm" class="h-8" onclick={() => (mode = 'list')}>Done</Button>
      </div>
    </div>
  {/if}
</div>
