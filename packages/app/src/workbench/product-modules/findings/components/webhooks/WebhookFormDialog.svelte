<script lang="ts">
  import { toast } from 'svelte-sonner';
  import Check from '@lucide/svelte/icons/check';
  import Copy from '@lucide/svelte/icons/copy';
  import { Button } from '$lib/components/ui/button';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import { Switch } from '$lib/components/ui/switch';
  import * as Dialog from '$lib/components/ui/dialog';
  import { apiClient } from '$lib/api/browser-client';
  import {
    WEBHOOK_EVENT_TYPES,
    createWebhook,
    updateWebhook,
    type WebhookEndpoint,
    type WebhookEventType,
  } from '$lib/api/webhooks';
  import { eventLabel, isValidWebhookUrl } from './webhooks-view-model';

  let {
    projectId,
    open = $bindable(false),
    endpoint = null,
    onSaved,
  }: {
    projectId: string;
    open?: boolean;
    /** When provided, the dialog edits this endpoint; otherwise it creates one. */
    endpoint?: WebhookEndpoint | null;
    onSaved?: () => void;
  } = $props();

  const client = $derived(apiClient.withProject(projectId));

  let name = $state('');
  let url = $state('');
  let events = $state<WebhookEventType[]>([...WEBHOOK_EVENT_TYPES]);
  let enabled = $state(true);
  let error = $state<string | null>(null);
  let saving = $state(false);

  // Create-only one-time secret step inside the same dialog.
  let secret = $state<string | null>(null);
  let copied = $state(false);

  $effect(() => {
    if (open) reset();
  });

  function reset(): void {
    name = endpoint?.name ?? '';
    url = endpoint?.url ?? '';
    events = endpoint ? [...endpoint.events] : [...WEBHOOK_EVENT_TYPES];
    enabled = endpoint?.enabled ?? true;
    error = null;
    saving = false;
    secret = null;
    copied = false;
  }

  function toggleEvent(event: WebhookEventType, checked: boolean): void {
    if (checked) {
      if (!events.includes(event)) events = [...events, event];
    } else {
      events = events.filter((entry) => entry !== event);
    }
  }

  async function submit(): Promise<void> {
    error = null;
    const trimmedName = name.trim();
    const trimmedUrl = url.trim();
    if (!trimmedName) {
      error = 'Enter a name.';
      return;
    }
    if (!isValidWebhookUrl(trimmedUrl)) {
      error = 'Enter a valid http(s) URL.';
      return;
    }
    if (events.length === 0) {
      error = 'Select at least one event.';
      return;
    }
    saving = true;
    try {
      if (endpoint) {
        await updateWebhook(client, endpoint.id, {
          name: trimmedName,
          url: trimmedUrl,
          events,
          enabled,
        });
        toast.success('Webhook updated');
        open = false;
        onSaved?.();
      } else {
        const created = await createWebhook(client, {
          name: trimmedName,
          url: trimmedUrl,
          events,
          enabled,
        });
        secret = created.webhook.signingSecret ?? null;
        copied = false;
        toast.success('Webhook created');
        onSaved?.();
      }
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not save webhook.';
    } finally {
      saving = false;
    }
  }

  async function copySecret(): Promise<void> {
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret);
      copied = true;
      toast.success('Signing secret copied');
    } catch {
      toast.error('Clipboard unavailable. Select and copy the secret manually.');
    }
  }

  function finishSecret(): void {
    open = false;
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="sm:max-w-lg">
    {#if secret}
      <Dialog.Header>
        <Dialog.Title>Signing secret</Dialog.Title>
        <Dialog.Description>Copy it now — it cannot be shown again.</Dialog.Description>
      </Dialog.Header>
      <button
        type="button"
        onclick={copySecret}
        class="my-4 flex w-full items-center gap-2 rounded-md border border-border bg-muted/40 p-3 text-left"
        aria-label="Copy signing secret"
      >
        <code class="min-w-0 flex-1 break-all font-mono text-caption">{secret}</code>
        {#if copied}
          <Check class="size-4 shrink-0 text-success" />
        {:else}
          <Copy class="size-4 shrink-0 text-muted-foreground" />
        {/if}
      </button>
      <Dialog.Footer>
        <Button class="h-9" onclick={finishSecret}>Done</Button>
      </Dialog.Footer>
    {:else}
      <form
        onsubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Dialog.Header>
          <Dialog.Title>{endpoint ? 'Edit endpoint' : 'Add endpoint'}</Dialog.Title>
        </Dialog.Header>

        <div class="my-4 space-y-4">
          <div class="space-y-1.5">
            <Label for="webhook-form-name">Name</Label>
            <Input
              id="webhook-form-name"
              bind:value={name}
              placeholder="Security Slack"
              class="h-9"
            />
          </div>
          <div class="space-y-1.5">
            <Label for="webhook-form-url">URL</Label>
            <Input
              id="webhook-form-url"
              bind:value={url}
              placeholder="https://example.com/hook"
              class="h-9 font-mono text-caption"
            />
            <p class="text-caption text-muted-foreground">Public URLs must use https.</p>
          </div>
          <div class="space-y-2">
            <Label>Events</Label>
            {#each WEBHOOK_EVENT_TYPES as event (event)}
              <label
                class="flex cursor-pointer items-center gap-2.5 rounded-md border border-border px-3 py-2 text-body"
              >
                <input
                  type="checkbox"
                  class="size-4 accent-primary"
                  checked={events.includes(event)}
                  onchange={(e) => toggleEvent(event, e.currentTarget.checked)}
                />
                <span>{eventLabel(event)}</span>
                <code class="ml-auto text-micro text-muted-foreground">{event}</code>
              </label>
            {/each}
          </div>
          <label
            class="flex cursor-pointer items-center justify-between rounded-md border border-border px-3 py-2 text-body"
          >
            <span>Enabled</span>
            <Switch bind:checked={enabled} />
          </label>
          {#if error}
            <p class="text-body text-destructive">{error}</p>
          {/if}
        </div>

        <Dialog.Footer>
          <Button type="button" variant="outline" class="h-9" onclick={() => (open = false)}>
            Cancel
          </Button>
          <Button type="submit" class="h-9" disabled={saving}>
            {saving ? 'Saving…' : endpoint ? 'Save changes' : 'Create endpoint'}
          </Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>
