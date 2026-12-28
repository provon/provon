<script lang="ts">
  import Bell from '@lucide/svelte/icons/bell';
  import BellOff from '@lucide/svelte/icons/bell-off';
  import { Button } from '$lib/components/ui/button';
  import { setTaskNotificationsEnabled, taskNotificationsEnabled } from './task-alert-preferences';

  let { projectId, userId }: { projectId: string; userId: string } = $props();
  let available = $state(false);
  let enabled = $state(false);
  let hint = $state('');

  $effect(() => {
    available = typeof Notification !== 'undefined' && window.isSecureContext;
    enabled = available && Notification.permission === 'granted' &&
      taskNotificationsEnabled(projectId, userId);
    hint = '';
  });

  async function toggle() {
    try {
      if (enabled) {
        setTaskNotificationsEnabled(projectId, userId, false);
        enabled = false;
        hint = '';
      } else if ((await Notification.requestPermission()) === 'granted') {
        setTaskNotificationsEnabled(projectId, userId, true);
        enabled = true;
        hint = 'Keep this project open in Provon to receive alerts.';
      } else {
        hint = 'Allow notifications in your browser or system settings and try again.';
      }
    } catch {
      hint = 'Notifications are unavailable on this device.';
    }
  }
</script>

{#if available}
  <div class="flex flex-wrap items-center gap-2">
    <Button variant="outline" size="sm" aria-pressed={enabled} class="gap-1.5" onclick={() => void toggle()}>
      {#if enabled}<BellOff class="size-3.5" />{:else}<Bell class="size-3.5" />{/if}
      {enabled ? 'Turn off task alerts' : 'Notify me when tasks get blocked'}
    </Button>
    {#if hint}<span role="status" class="text-caption text-muted-foreground">{hint}</span>{/if}
  </div>
{/if}
