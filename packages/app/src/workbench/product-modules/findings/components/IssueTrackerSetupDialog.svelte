<script lang="ts">
  import { apiClient } from '$lib/api/browser-client';
  import {
    deleteProjectConnector,
    updateProjectConnector,
  } from '$lib/api/project-connectors';
  import { apiUrl } from '$lib/api/origin';
  import { Button } from '$lib/components/ui/button';
  import * as Dialog from '$lib/components/ui/dialog';
  import { Input } from '$lib/components/ui/input';
  import { Label } from '$lib/components/ui/label';
  import { Switch } from '$lib/components/ui/switch';
  import type { ProjectConnectorRecord } from '@provon/api/connectors/types';
  import { toast } from 'svelte-sonner';
  import Lock from '@lucide/svelte/icons/lock';
  import {
    getIssueTrackerDefinition,
    issueTrackerConfig,
    issueTrackerConfigFromForm,
    type IssueTrackerKind,
  } from './issue-tracker-setup';

  let {
    open = $bindable(false),
    projectId,
    kind,
    record,
    onChanged,
  }: {
    open?: boolean;
    projectId: string;
    kind: IssueTrackerKind;
    record: ProjectConnectorRecord | undefined;
    onChanged?: () => Promise<void> | void;
  } = $props();

  const definition = $derived(getIssueTrackerDefinition(kind));
  const authorizeHref = $derived(
    apiUrl(
      `/v1/projects/${encodeURIComponent(projectId)}/integrations/${encodeURIComponent(kind)}/authorize`,
    ),
  );

  let formEl = $state<HTMLFormElement | null>(null);
  let values = $state<Record<string, string>>({});
  let enabled = $state(true);
  let saving = $state(false);
  let removing = $state(false);
  let error = $state<string | null>(null);

  $effect(() => {
    if (open) {
      values = issueTrackerConfig(kind, record);
      enabled = record?.enabled ?? true;
      error = null;
    }
  });

  function formValue(name: string): string {
    const form = formEl;
    if (!form) return values[name] ?? '';
    const value = new FormData(form).get(name);
    return typeof value === 'string' ? value : '';
  }

  async function handleSave(event: Event): Promise<void> {
    event.preventDefault();
    if (!definition || saving) return;
    saving = true;
    error = null;
    try {
      const fieldValues = Object.fromEntries(
        definition.fields.map((field) => [field.name, formValue(field.name)]),
      );
      await updateProjectConnector(apiClient.withProject(projectId), kind, {
        enabled,
        config: issueTrackerConfigFromForm(kind, fieldValues),
        secret: formValue('secret') || null,
      });
      await onChanged?.();
      toast.success(`${definition.name} saved`);
      open = false;
    } catch (err) {
      error = err instanceof Error ? err.message : 'Could not save the issue tracker';
    } finally {
      saving = false;
    }
  }

  async function handleRemove(): Promise<void> {
    if (!definition || saving || removing) return;
    removing = true;
    error = null;
    try {
      await deleteProjectConnector(apiClient.withProject(projectId), kind);
      await onChanged?.();
      toast.success(`${definition.name} removed`);
      open = false;
    } catch (err) {
      error = err instanceof Error ? err.message : 'Could not remove the issue tracker';
    } finally {
      removing = false;
    }
  }
</script>

{#if definition}
  <Dialog.Root bind:open>
    <Dialog.Content class="rounded-md border-border shadow-none sm:max-w-lg">
      <Dialog.Header>
        <div class="flex items-center gap-2.5">
          <span
            class="flex size-8 shrink-0 items-center justify-center rounded-md border bg-muted dark:border-transparent dark:bg-white"
          >
            <img class="size-5" src={definition.icon} alt="" aria-hidden="true" />
          </span>
          <div>
            <Dialog.Title>{definition.name}</Dialog.Title>
            <Dialog.Description>
              Confirmed Findings open repair issues here, and status syncs back to Provon.
            </Dialog.Description>
          </div>
        </div>
      </Dialog.Header>

      <div class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border/70 p-3">
          <div class="min-w-0">
            <p class="text-label font-medium text-foreground">Authorize with {definition.name}</p>
            <p class="mt-0.5 text-caption text-muted-foreground">
              Recommended. Falls back to the manual credential below when OAuth is unavailable.
            </p>
          </div>
          <Button href={authorizeHref} variant={record ? 'outline' : 'default'} class="h-8 shrink-0 text-label shadow-none">
            {record ? 'Reconnect' : `Connect ${definition.name}`}
          </Button>
        </div>

        <form method="POST" onsubmit={handleSave} bind:this={formEl} class="space-y-3">
          <p class="text-label font-medium text-foreground">Manual credential and default destination</p>
          <div class="grid gap-3 sm:grid-cols-2">
            {#each definition.fields as field (field.name)}
              <div class="space-y-1.5 {field.name === 'siteUrl' || field.name === 'instanceUrl' ? 'sm:col-span-2' : ''}">
                <Label for={`tracker-${field.name}`} class="text-caption">{field.label}</Label>
                <Input
                  id={`tracker-${field.name}`}
                  name={field.name}
                  value={values[field.name] ?? ''}
                  placeholder={field.placeholder}
                  class="h-8 text-label"
                />
              </div>
            {/each}
            <div class="space-y-1.5 sm:col-span-2">
              <Label for="tracker-secret" class="text-caption">{definition.secretLabel}</Label>
              <Input
                id="tracker-secret"
                name="secret"
                type="password"
                autocomplete="new-password"
                placeholder={record?.hasSecret ? '' : definition.secretPlaceholder}
                class="h-8 text-label"
              />
              {#if record?.hasSecret}
                <p class="flex items-center gap-1 text-caption text-muted-foreground">
                  <Lock class="size-3 shrink-0" />
                  Secret saved. Leave blank to keep it.
                </p>
              {/if}
            </div>
          </div>

          {#if record}
            <label class="flex items-center gap-2 text-label text-muted-foreground">
              <Switch bind:checked={enabled} aria-label={`Pause or enable ${definition.name}`} />
              {enabled ? 'Enabled for new repair handoffs' : 'Paused'}
            </label>
          {/if}

          {#if error}
            <p class="text-label text-destructive">{error}</p>
          {/if}

          <div class="flex items-center justify-between gap-2 border-t border-border/70 pt-3">
            {#if record}
              <Button
                type="button"
                variant="outline"
                class="h-8 text-label shadow-none"
                disabled={removing || saving}
                onclick={() => void handleRemove()}
              >
                {removing ? 'Removing...' : 'Remove'}
              </Button>
            {:else}
              <span></span>
            {/if}
            <Button type="submit" class="h-8 text-label shadow-none" disabled={saving}>
              {saving ? 'Saving...' : 'Save'}
            </Button>
          </div>
        </form>
      </div>
    </Dialog.Content>
  </Dialog.Root>
{/if}
