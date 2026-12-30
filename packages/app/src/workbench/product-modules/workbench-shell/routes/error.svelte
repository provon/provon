<script lang="ts">
  import { page } from '$app/state';
  import RotateCw from '@lucide/svelte/icons/rotate-cw';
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

  let isRetrying = $state(false);

  function goBack(): void {
    if (window.history.length > 1) {
      window.history.back();
      return;
    }
    window.location.assign('/');
  }

  function retry(): void {
    if (isRetrying) return;
    isRetrying = true;
    window.location.reload();
  }

  // Reload can leave the old document visible while the new response is pending,
  // and restoring from bfcache preserves component state. Always re-arm retry.
  $effect(() => {
    const resetRetry = (): void => {
      isRetrying = false;
    };
    window.addEventListener('pageshow', resetRetry);
    return () => window.removeEventListener('pageshow', resetRetry);
  });
</script>

<svelte:head>
  <title>{title} · Provon</title>
</svelte:head>

<EntryPageLayout>
  <div class="error-shell">
    <header class="error-header">
      <a class="error-brand" href="/" aria-label="Provon home">
        <BrandLockup />
      </a>
    </header>

    <main class="error-content" aria-labelledby="error-title">
      <p class="error-status">Error {page.status}</p>
      <h1 id="error-title">{title}</h1>
      <p class="error-description">{description}</p>

      <div class="error-actions">
        {#if isNotFound || isForbidden}
          <Button href="/" size="lg" class="min-w-36">Go to workspace</Button>
          <Button
            variant="outline"
            size="lg"
            class="min-w-36 text-foreground"
            onclick={goBack}
          >
            Go back
          </Button>
        {:else}
          <Button size="lg" class="min-w-36" disabled={isRetrying} onclick={retry}>
            <RotateCw
              class={isRetrying ? 'size-4 animate-spin' : 'size-4'}
              aria-hidden="true"
            />
            {isRetrying ? 'Trying again…' : 'Try again'}
          </Button>
          <Button
            href="/"
            variant="outline"
            size="lg"
            class="min-w-36 text-foreground"
          >
            Go to workspace
          </Button>
        {/if}
      </div>
    </main>
  </div>
</EntryPageLayout>

<style>
  .error-shell {
    display: flex;
    flex: 1 0 auto;
    flex-direction: column;
    width: 100%;
  }

  .error-header {
    display: flex;
    align-items: center;
    min-height: 28px;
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
    flex: 1;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 48px 0 64px;
    text-align: center;
  }

  .error-status {
    display: inline-flex;
    align-items: center;
    height: 26px;
    margin: 0;
    padding: 0 11px;
    border: 1px solid var(--border);
    border-radius: 9999px;
    background: var(--card);
    color: var(--muted-foreground);
    font-size: var(--text-caption);
    font-weight: 500;
    line-height: 1;
    font-variant-numeric: tabular-nums;
  }

  h1 {
    margin: 18px 0 0;
    color: var(--foreground);
    font-size: var(--text-heading);
    line-height: var(--text-heading--line-height);
    font-weight: 500;
    letter-spacing: var(--tracking-tight-title);
    text-wrap: balance;
  }

  .error-description {
    max-width: 360px;
    margin: 12px 0 0;
    color: var(--muted-foreground);
    font-size: var(--text-subhead);
    line-height: var(--leading-copy);
    text-wrap: balance;
  }

  .error-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    align-items: center;
    gap: 10px;
    margin-top: 28px;
  }

  @media (max-width: 640px) {
    .error-content {
      padding: 40px 0;
    }

    .error-actions {
      width: 100%;
      max-width: 320px;
      flex-direction: column;
    }

    .error-actions :global([data-slot='button']) {
      width: 100%;
    }
  }

  @media (max-height: 640px) {
    .error-content {
      padding: 32px 0;
    }
  }
</style>
