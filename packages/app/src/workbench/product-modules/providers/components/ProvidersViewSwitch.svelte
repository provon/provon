<script lang="ts">
  import { goto } from '$app/navigation';
  import { Segmented } from '$lib/components/ui/segmented';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';
  import { familySwitchLabels } from '../provider-family';

  let {
    projectSlug,
    family,
    chatModelCount = null,
    decisionModelCount = null,
    onFamilyChange,
  }: {
    projectSlug: string;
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
        ? workspaceProjectRoutes.modelsDecision(projectSlug)
        : workspaceProjectRoutes.models(projectSlug),
    );
  }
</script>

<Segmented
  value={family}
  {options}
  ariaLabel="Provider kind"
  onValueChange={handleValueChange}
/>
