<script lang="ts">
  import type { Snippet } from 'svelte';
  import Building2 from '@lucide/svelte/icons/building-2';
  import FolderKanban from '@lucide/svelte/icons/folder-kanban';
  import UserRound from '@lucide/svelte/icons/user-round';
  import ShieldCheck from '@lucide/svelte/icons/shield-check';
  import SettingsSection from './SettingsSection.svelte';

  let { title, scope, subject, accessLabel, children } = $props<{
    title: string;
    scope: 'account' | 'project' | 'organization';
    subject?: string;
    accessLabel?: string;
    children: Snippet;
  }>();

  const ScopeIcon = $derived(
    scope === 'account' ? UserRound : scope === 'project' ? FolderKanban : Building2,
  );
  const scopeLabel = $derived(
    scope === 'account' ? 'Personal account' : scope === 'project' ? 'Project' : 'Organization',
  );
</script>

<!-- Settings frame for host-owned sections and standalone host extension pages (for example billing). -->
<div class="mx-auto w-full min-w-0" data-settings-scope={scope}>
  <SettingsSection {title} heading="h1" aria-label={title}>
    {#snippet meta()}
      <p class="flex min-w-0 items-center gap-2">
        <ScopeIcon class="size-4 shrink-0" aria-hidden="true" />
        <span class="shrink-0">{scopeLabel}</span>
        {#if subject}
          <span aria-hidden="true">·</span>
          <span class="min-w-0 break-words">{subject}</span>
        {/if}
      </p>
      {#if accessLabel}
        <p class="flex items-center gap-1.5">
          <ShieldCheck class="size-3.5 shrink-0" aria-hidden="true" />{accessLabel}
        </p>
      {/if}
    {/snippet}
    {@render children()}
  </SettingsSection>
</div>
