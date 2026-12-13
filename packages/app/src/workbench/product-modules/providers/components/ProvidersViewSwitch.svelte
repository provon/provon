<script lang="ts">
  import { goto } from '$app/navigation';
  import { Segmented } from '$lib/components/ui/segmented';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';

  let {
    projectSlug,
    family,
    onFamilyChange,
  }: {
    projectSlug: string;
    family: 'chat' | 'decision';
    /**
     * Controlled mode (Settings → Models): the owner keeps the family in the
     * URL and updates it through this callback. When omitted the switch keeps
     * its standalone route navigation.
     */
    onFamilyChange?: (family: 'chat' | 'decision') => void;
  } = $props();

  const options: ReadonlyArray<{ value: 'chat' | 'decision'; label: string }> = [
    { value: 'chat', label: 'Chat' },
    { value: 'decision', label: 'Decision' },
  ];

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
