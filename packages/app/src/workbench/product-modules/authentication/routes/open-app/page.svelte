<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import * as Card from '$lib/components/ui/card';
  import AuthCardShell from '../../components/AuthCardShell.svelte';

  const desktopLink = 'provon://open-app';
</script>

<svelte:head>
  <title>You're signed in · Provon</title>
</svelte:head>

<AuthCardShell title="You're signed in" description="You're signed in and may close this tab.">
  <Card.Content class="space-y-4">
    <Button href={desktopLink} class="h-10 w-full text-body font-medium shadow-none">
      Open Provon
    </Button>
  </Card.Content>
</AuthCardShell>
