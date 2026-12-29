<script lang="ts">
  import { page } from '$app/state';
  import BrandLockup from '$lib/components/brand/BrandLockup.svelte';
  import EntryPageLayout from '$lib/components/shell/EntryPageLayout.svelte';
  import { Button } from '$lib/components/ui/button';

  const isNotFound = $derived(page.status === 404);
  const isForbidden = $derived(page.status === 403);
  const title = $derived(
    isNotFound ? 'Page not found' : isForbidden ? 'Access is restricted' : 'Something went wrong',
  );
  const description = $derived(
    isNotFound
      ? 'The link may be outdated, or the page may no longer exist.'
      : isForbidden
        ? 'You do not have access to this page. Try another workspace or ask an administrator.'
        : 'The page could not be loaded. Try again, or return to your workspace.',
  );

  function goBack(): void {
    if (window.history.length > 1) {
      window.history.back();
      return;
    }
    window.location.assign('/');
  }

  function retry(): void {
    window.location.reload();
  }
</script>

<svelte:head>
  <title>{page.status} · Provon</title>
</svelte:head>

<EntryPageLayout>
  <div class="error-shell">
    <a class="error-brand" href="/" aria-label="Provon home">
      <BrandLockup />
    </a>

    <main class="error-content" aria-labelledby="error-title">
      <p class="error-status">{page.status}</p>
      <h1 id="error-title">{title}</h1>
      <p class="error-description">{description}</p>

      <div class="error-actions">
        {#if isNotFound || isForbidden}
          <Button href="/" size="lg" class="min-w-32">Go to workspace</Button>
          <Button variant="ghost" size="lg" class="text-muted-foreground" onclick={goBack}>
            Go back
          </Button>
        {:else}
          <Button size="lg" class="min-w-32" onclick={retry}>Try again</Button>
          <Button href="/" variant="ghost" size="lg" class="text-muted-foreground">
            Go to workspace
          </Button>
        {/if}
      </div>
    </main>
  </div>
</EntryPageLayout>

<style>
  .error-shell {
    width: min(100%, 360px);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 40px;
  }

  .error-brand {
    display: inline-flex;
    border-radius: var(--radius-sm);
    color: var(--foreground);
    text-decoration: none;
    outline: none;
  }

  .error-brand:focus-visible {
    box-shadow: 0 0 0 3px color-mix(in oklch, var(--ring) 30%, transparent);
  }

  .error-content {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
  }

  .error-status {
    margin: 0;
    color: var(--foreground);
    font-size: var(--text-display);
    line-height: var(--leading-display);
    font-weight: 500;
    letter-spacing: var(--tracking-tight-title);
    font-variant-numeric: tabular-nums;
  }

  h1 {
    margin: 12px 0 0;
    color: var(--foreground);
    font-size: var(--text-title-lg);
    line-height: var(--text-title-lg--line-height);
    font-weight: 500;
    letter-spacing: var(--tracking-tight-title);
  }

  .error-description {
    max-width: 300px;
    margin: 8px 0 0;
    color: var(--muted-foreground);
    font-size: var(--text-body);
    line-height: var(--leading-copy);
    text-wrap: balance;
  }

  .error-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    gap: 8px;
    margin-top: 28px;
  }

  @media (max-width: 640px) {
    .error-actions {
      width: 100%;
      flex-direction: column;
    }

    .error-actions :global([data-slot='button']) {
      width: 100%;
    }
  }
</style>
