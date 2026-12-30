<script lang="ts">
  import { toast } from 'svelte-sonner';
  import {
    getInboxNotificationPreferences,
    updateInboxNotificationPreferences,
  } from '$lib/api/inbox';
  import { apiClient } from '$lib/api/browser-client';
  import { Button } from '$lib/components/ui/button';
  import * as Select from '$lib/components/ui/select';
  import { Skeleton } from '$lib/components/ui/skeleton';
  import { Switch } from '$lib/components/ui/switch';
  import SettingsGroup from '$lib/components/shell/SettingsGroup.svelte';
  import SettingsSection from '$lib/components/shell/SettingsSection.svelte';
  import type { InboxItemKind } from '@provon/inbox/inbox';
  import type {
    InboxNotificationPreferences,
    InboxNotificationScope,
  } from '@provon/inbox/inbox-notifications';

  const kinds: readonly { kind: InboxItemKind; label: string; description: string }[] = [
    {
      kind: 'answer',
      label: 'Answer needed',
      description: 'The agent asked a question and is waiting for a reply.',
    },
    {
      kind: 'unblock',
      label: 'Access or input needed',
      description: 'Something outside the task must be restored before it can continue.',
    },
    {
      kind: 'reconnect',
      label: 'Disconnected',
      description: 'The runner went offline or stopped reporting before finishing.',
    },
    {
      kind: 'decide',
      label: 'Stopped with an error',
      description: 'The run ended without a clear recovery step and needs a decision.',
    },
    {
      kind: 'review',
      label: 'Ready for review',
      description: 'A finished result is waiting to be accepted or sent back.',
    },
    {
      kind: 'mention',
      label: 'Mentions',
      description: 'Someone @-mentions you in a task comment.',
    },
    {
      kind: 'reply',
      label: 'Replies',
      description: 'Someone replies to a comment you wrote.',
    },
    {
      kind: 'comment',
      label: 'Comments on tasks you follow',
      description: 'Someone comments on a task you created, commented on, or were mentioned in.',
    },
  ];

  const scopeLabels: Record<InboxNotificationScope, string> = {
    mine: 'Tasks I dispatched',
    project: 'All tasks in this project',
  };

  let { project }: { project: { id: string; slug: string; name: string } } = $props();

  let preferences = $state<InboxNotificationPreferences | null>(null);
  let loading = $state(true);
  let loadError = $state<string | null>(null);
  let saving = $state(false);
  let reloadToken = $state(0);

  $effect(() => {
    const projectId = project.id;
    reloadToken;
    const client = apiClient.withProject(projectId);
    let active = true;
    loading = true;
    loadError = null;
    getInboxNotificationPreferences(client)
      .then((result) => {
        if (!active) return;
        preferences = result.preferences;
        loading = false;
      })
      .catch((error: unknown) => {
        if (!active) return;
        loadError = error instanceof Error ? error.message : 'Could not load notification settings.';
        loading = false;
      });
    return () => {
      active = false;
    };
  });

  async function apply(next: InboxNotificationPreferences): Promise<void> {
    if (saving) return;
    const previous = preferences;
    preferences = next;
    saving = true;
    try {
      const result = await updateInboxNotificationPreferences(
        apiClient.withProject(project.id),
        next,
      );
      preferences = result.preferences;
    } catch (error) {
      preferences = previous;
      toast.error('Could not update notification settings', {
        description: error instanceof Error ? error.message : 'An unexpected error occurred',
      });
    } finally {
      saving = false;
    }
  }

  async function setSystem(checked: boolean): Promise<void> {
    if (!preferences) return;
    if (checked) {
      if (typeof Notification === 'undefined' || !window.isSecureContext) {
        toast.error('System notifications are unavailable on this device.');
        return;
      }
      if (Notification.permission !== 'granted') {
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') {
          toast.error('Allow notifications in your browser or system settings and try again.');
          return;
        }
      }
    }
    await apply({ ...preferences, system: checked });
  }

  function setScope(value: string | undefined): void {
    if (value !== 'mine' && value !== 'project') return;
    if (!preferences || preferences.scope === value) return;
    void apply({ ...preferences, scope: value });
  }

  function setKind(kind: InboxItemKind, checked: boolean): void {
    if (!preferences) return;
    void apply({ ...preferences, kinds: { ...preferences.kinds, [kind]: checked } });
  }
</script>

<SettingsSection
  title="Inbox notifications"
  description="Choose when Provon alerts you about tasks in your Inbox."
>
  {#if loading && !preferences}
    <div class="space-y-4" aria-label="Loading notification settings">
      <Skeleton class="h-6 w-48" />
      <Skeleton class="h-24 w-full rounded-2xl" />
      <Skeleton class="h-40 w-full rounded-2xl" />
    </div>
  {:else if loadError && !preferences}
    <div class="flex flex-col items-start gap-3" role="alert">
      <p class="text-body text-muted-foreground">{loadError}</p>
      <Button type="button" variant="outline" onclick={() => reloadToken++}>Try again</Button>
    </div>
  {:else if preferences}
    <div class="space-y-8">
      <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p class="font-medium">Notify me about</p>
        <Select.Root
          type="single"
          value={preferences.scope}
          onValueChange={setScope}
        >
          <Select.Trigger class="w-56" aria-label="Notification scope" disabled={saving}>
            {scopeLabels[preferences.scope]}
          </Select.Trigger>
          <Select.Content>
            {#each Object.entries(scopeLabels) as [value, label]}
              <Select.Item {value} {label} />
            {/each}
          </Select.Content>
        </Select.Root>
      </div>

      <SettingsGroup title="What needs to happen">
        {#each kinds as item (item.kind)}
          <div class="flex flex-col gap-3 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div class="min-w-0">
              <p class="font-medium">{item.label}</p>
              <p class="mt-0.5 text-label text-muted-foreground">{item.description}</p>
            </div>
            <Switch
              checked={preferences.kinds[item.kind]}
              size="sm"
              disabled={saving}
              aria-label={item.label}
              onCheckedChange={(checked) => setKind(item.kind, checked)}
            />
          </div>
        {/each}
      </SettingsGroup>

      <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div class="min-w-0">
          <p class="font-medium">System notifications</p>
          <p class="mt-0.5 text-label text-muted-foreground">
            Also alert outside the Workbench tab when Provon is running.
          </p>
        </div>
        <Switch
          checked={preferences.system}
          size="sm"
          disabled={saving}
          aria-label="System notifications"
          onCheckedChange={(checked) => void setSystem(checked)}
        />
      </div>
    </div>
  {/if}
</SettingsSection>
