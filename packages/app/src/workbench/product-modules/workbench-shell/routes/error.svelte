<script lang="ts">
  import { page } from '$app/state';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import House from '@lucide/svelte/icons/house';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import BrandLockup from '$lib/components/brand/BrandLockup.svelte';
  import EntryPageLayout from '$lib/components/shell/EntryPageLayout.svelte';
  import { Button } from '$lib/components/ui/button';

  const isNotFound = $derived(page.status === 404);
  const isForbidden = $derived(page.status === 403);
  const eyebrow = $derived(isNotFound ? '404' : isForbidden ? '403' : 'Something went wrong');
  const title = $derived(
    isNotFound ? 'This page could not be found' : isForbidden ? 'Access is restricted' : 'We hit a problem',
  );
  const description = $derived(
    isNotFound
      ? 'The link may be outdated, or the resource may no longer exist.'
      : isForbidden
        ? 'You do not have access to this resource. Try another workspace or ask an administrator.'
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

    <main class="error-panel" aria-labelledby="error-title">
      <div class="error-symbol" aria-hidden="true">
        <CircleAlert class="size-5" />
      </div>

      <p class="error-eyebrow">{eyebrow}</p>
      <h1 id="error-title">{title}</h1>
      <p class="error-description">{description}</p>

      <div class="error-actions">
        <Button href="/" size="lg" class="min-w-32 gap-1.5">
          <House class="size-3.5" />
          Go to workspace
        </Button>
        {#if isNotFound || isForbidden}
          <Button variant="outline" size="lg" class="min-w-28 gap-1.5" onclick={goBack}>
            <ArrowLeft class="size-3.5" />
            Go back
          </Button>
        {:else}
          <Button variant="outline" size="lg" class="min-w-28 gap-1.5" onclick={retry}>
            <RefreshCw class="size-3.5" />
            Try again
          </Button>
        {/if}
      </div>
    </main>

    <p class="error-footnote">Error {page.status}</p>
  </div>
</EntryPageLayout>

<style>
  :global(html:has(.error-panel)),
  :global(body:has(.error-panel)) {
    overflow: auto;
  }

  /* Centered column like AuthCardShell: the brand sits above the card so the
     desktop traffic lights never cover it. */
  .error-shell {
    width: min(100%, 520px);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 20px;
  }

  .error-brand {
    display: inline-flex;
    margin-bottom: 4px;
    border-radius: var(--radius-sm);
    color: var(--foreground);
    text-decoration: none;
    outline: none;
  }

  .error-brand:focus-visible {
    box-shadow: 0 0 0 3px color-mix(in oklch, var(--ring) 30%, transparent);
  }

  .error-panel {
    width: 100%;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    padding: 40px;
    border: 1px solid var(--border);
    border-radius: 20px;
    background: var(--card);
    box-shadow: none;
  }

  .error-symbol {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin-bottom: 28px;
    border-radius: 999px;
    background: var(--muted);
    color: var(--muted-foreground);
  }

  .error-eyebrow {
    margin: 0 0 8px;
    color: var(--muted-foreground);
    font-size: var(--text-label);
    line-height: var(--text-label--line-height);
    font-weight: 500;
    letter-spacing: 0;
  }

  h1 {
    margin: 0;
    color: var(--foreground);
    font-size: var(--text-panel-title);
    line-height: var(--text-panel-title--line-height);
    font-weight: 500;
    letter-spacing: var(--tracking-tight-title);
  }

  .error-description {
    max-width: 420px;
    margin: 12px 0 0;
    color: var(--muted-foreground);
    font-size: var(--text-body);
    line-height: var(--leading-copy);
  }

  .error-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    margin-top: 28px;
  }

  .error-footnote {
    margin: 0;
    color: var(--muted-foreground);
    font-family: var(--font-mono);
    font-size: var(--text-caption);
    line-height: var(--text-caption--line-height);
  }

  @media (max-width: 640px) {
    .error-panel {
      padding: 28px 24px;
    }

    .error-actions {
      width: 100%;
      flex-direction: column;
    }

    .error-actions :global([data-slot='button']) {
      width: 100%;
    }
  }
</style>
