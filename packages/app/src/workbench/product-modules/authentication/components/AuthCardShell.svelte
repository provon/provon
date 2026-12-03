<script lang="ts">
  import type { Snippet } from 'svelte';
  import * as Card from '$lib/components/ui/card';
  import BrandLockup from '$lib/components/brand/BrandLockup.svelte';
  import EntryPageLayout from '$lib/components/shell/EntryPageLayout.svelte';

  // Shared shell for the utility auth pages (reset-password, invite, auth error)
  // that don't use the full split-panel AuthPage. Keeps brand, spacing, safe-area
  // padding, and the mobile-safe (top-aligned, scrollable) layout consistent with
  // the primary sign-in page. Content is provided via a children snippet.
  let { title, description, children } = $props<{
    title: string;
    description?: string;
    children: Snippet;
  }>();
</script>

<EntryPageLayout>
  <div class="auth-card-shell">
    <a class="auth-card-brand" href="/" aria-label="Provon home">
      <BrandLockup />
    </a>
    <Card.Root class="w-full rounded-2xl border-border bg-card shadow-none">
      <Card.Header class="space-y-2">
        <Card.Title class="text-title-lg font-medium tracking-tight">{title}</Card.Title>
        {#if description}
          <Card.Description>{description}</Card.Description>
        {/if}
      </Card.Header>
      {@render children()}
    </Card.Root>
  </div>
</EntryPageLayout>

<style>
  .auth-card-shell {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 24px;
    width: min(100%, 400px);
  }

  .auth-card-brand {
    display: inline-flex;
    color: var(--foreground);
    text-decoration: none;
  }
</style>
