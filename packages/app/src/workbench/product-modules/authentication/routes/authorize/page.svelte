<script lang="ts">
  import { page } from '$app/state';
  import { onMount } from 'svelte';
  import { USER_AUTHORIZATION_PATH } from '@provon/auth/paths';
  import { apiUrl } from '$lib/api/origin';

  const authorizationUrl = $derived(
    apiUrl(`${USER_AUTHORIZATION_PATH}${page.url.search}`),
  );

  onMount(() => {
    window.location.replace(authorizationUrl);
  });
</script>

<svelte:head>
  <title>Continue authorization · Provon</title>
</svelte:head>

<main class="grid min-h-screen place-items-center bg-background p-6 text-foreground">
  <p class="text-body text-muted-foreground">
    Continuing authorization.
    <a class="text-foreground underline" href={authorizationUrl}>Continue</a>
  </p>
</main>
