<script lang="ts">
  import { goto } from '$app/navigation';
  import { Button } from '$lib/components/ui/button';
  import * as Card from '$lib/components/ui/card';
  import * as Alert from '$lib/components/ui/alert';
  import AuthCardShell from '../../../components/AuthCardShell.svelte';
  import { apiClient } from '$lib/api/browser-client';
  import { acceptOrganizationInvitation } from '$lib/api/organizations';
  import { organizationSettingsHref } from '../../../../settings/settings-route';
  import { toast } from 'svelte-sonner';

  let { data } = $props<{ data: { token: string; email?: string | null } }>();

  let submitting = $state(false);
  let error = $state<string | null>(null);

  async function handleAccept(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (submitting) return;
    submitting = true;
    error = null;
    try {
      const accepted = await acceptOrganizationInvitation(apiClient, data.token);
      await goto(organizationSettingsHref(accepted.organizationId, 'members'));
    } catch (err) {
      error = err instanceof Error ? err.message : 'Could not accept invitation';
      toast.error('Invitation could not be accepted', { description: error });
    } finally {
      submitting = false;
    }
  }
</script>

<svelte:head>
  <title>Accept invitation · Provon</title>
</svelte:head>

<AuthCardShell
  title="Accept workspace invitation"
  description="Accepting will add your current account to the invited workspace."
>
  <Card.Content class="space-y-4">
    {#if error}
      <Alert.Root variant="destructive">
        <Alert.Title>Invitation could not be accepted</Alert.Title>
        <Alert.Description>{error}</Alert.Description>
      </Alert.Root>
    {/if}

    <form method="POST" onsubmit={handleAccept} class="space-y-3">
      <Button type="submit" disabled={submitting} class="h-10 w-full text-body font-medium shadow-none">
        {submitting ? 'Accepting...' : 'Accept invitation'}
      </Button>
      <Button href="/" variant="outline" class="h-10 w-full text-body font-medium shadow-none">Back to workspace</Button>
    </form>
  </Card.Content>
</AuthCardShell>
