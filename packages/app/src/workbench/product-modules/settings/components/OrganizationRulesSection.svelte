<script lang="ts">
  import { Button } from '$lib/components/ui/button';
  import { Skeleton } from '$lib/components/ui/skeleton';
  import SettingsSection from '$lib/components/shell/SettingsSection.svelte';
  import { apiClient } from '$lib/api/browser-client';
  import { workspaceOrganizationRoutes } from '$lib/workspace/organization-routes';
  import RulesPanel from '../../rules/RulesPanel.svelte';
  import {
    familyFromQueryValue,
    familyToQueryValue,
    type FamilyFilter,
  } from '../../rules/rule-roster';
  import {
    loadRulesPanelData,
    type RulesPanelData,
  } from '../../rules/rules-panel-data';
  import {
    currentSettingsHref,
    navigateSettings,
    settingsHistoryHref,
  } from '../settings-url';

  type LoadState =
    | { status: 'loading' }
    | { status: 'ready'; data: RulesPanelData }
    | { status: 'error'; message: string };

  let { organization }: { organization: { id: string; slug: string } } = $props();

  let state = $state<LoadState>({ status: 'loading' });
  let requestToken = 0;

  // Shallow settings routing updates page.state but not SvelteKit's page.url, so
  // the canonical Rules URL (including ?family) comes from the settings history
  // state, falling back to the live location on direct loads.
  const settingsHref = $derived(settingsHistoryHref() ?? currentSettingsHref());
  const family = $derived.by((): FamilyFilter => {
    if (!settingsHref) return 'all';
    return familyFromQueryValue(
      new URL(settingsHref, 'http://settings.local').searchParams.get('family'),
    );
  });

  function selectFamily(next: FamilyFilter): void {
    const queryValue = familyToQueryValue(next);
    const href = queryValue
      ? workspaceOrganizationRoutes.rules(organization.slug, { family: queryValue })
      : workspaceOrganizationRoutes.rules(organization.slug);
    navigateSettings(href);
  }

  async function load(organizationId: string, organizationSlug: string): Promise<void> {
    const token = ++requestToken;
    state = { status: 'loading' };
    try {
      const data = await loadRulesPanelData(apiClient.withOrganization(organizationId), {
        id: organizationId,
        slug: organizationSlug,
      });
      if (token === requestToken) state = { status: 'ready', data };
    } catch (cause) {
      if (token !== requestToken) return;
      state = {
        status: 'error',
        message: cause instanceof Error ? cause.message : 'Could not load rules.',
      };
    }
  }

  $effect(() => {
    void organization.id;
    void organization.slug;
    void load(organization.id, organization.slug);
  });
</script>

<svelte:head>
  <title>Rules · Settings · Provon</title>
</svelte:head>

<SettingsSection
  title="Rules"
  description="Rules that enforce at runtime, guide agent work, or learn organization memory. Shared across every project in the organization."
>
  {#if state.status === 'loading'}
    <div class="space-y-4" aria-label="Loading rules">
      <Skeleton class="h-6 w-48" />
      <Skeleton class="h-24 w-full rounded-2xl" />
      <Skeleton class="h-40 w-full rounded-2xl" />
    </div>
  {:else if state.status === 'error'}
    <div
      class="flex flex-col items-start gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-6"
      role="alert"
    >
      <p class="m-0 text-body font-medium text-destructive">Rules could not be loaded</p>
      <p class="m-0 text-label text-muted-foreground">{state.message}</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onclick={() => void load(organization.id, organization.slug)}
      >
        Try again
      </Button>
    </div>
  {:else}
    <RulesPanel data={state.data} {family} onFamilyChange={selectFamily} />
  {/if}
</SettingsSection>
