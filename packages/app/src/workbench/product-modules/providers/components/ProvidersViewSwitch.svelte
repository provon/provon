<script lang="ts">
  import { goto } from '$app/navigation';
  import { Segmented } from '$lib/components/ui/segmented';
  import { workspaceOrganizationRoutes } from '$lib/workspace/organization-routes';
  import { familySwitchLabels } from '../provider-family';

  let {
    organizationSlug,
    family,
    chatModelCount = null,
    decisionModelCount = null,
    onFamilyChange,
  }: {
    organizationSlug: string;
    family: 'chat' | 'decision';
    /** Number of available models in each family's manifest. */
    chatModelCount?: number | null;
    decisionModelCount?: number | null;
    /**
     * Controlled mode (Settings → Models): the owner keeps the family in the
     * URL and updates it through this callback. When omitted the switch keeps
     * its standalone route navigation.
     */
    onFamilyChange?: (family: 'chat' | 'decision') => void;
  } = $props();

  const switchLabels = $derived(familySwitchLabels(chatModelCount, decisionModelCount));
  const options = $derived([
    { value: 'chat' as const, label: switchLabels.chat },
    { value: 'decision' as const, label: switchLabels.decision },
  ]);

  function handleValueChange(next: 'chat' | 'decision'): void {
    if (next === family) return;
    if (onFamilyChange) {
      onFamilyChange(next);
      return;
    }
    void goto(
      next === 'decision'
        ? workspaceOrganizationRoutes.modelsDecision(organizationSlug)
        : workspaceOrganizationRoutes.models(organizationSlug),
    );
  }
</script>

<Segmented
  value={family}
  {options}
  ariaLabel="Provider kind"
  onValueChange={handleValueChange}
/>
