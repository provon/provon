<script lang="ts">
  import { goto } from '$app/navigation';
  import { Segmented } from '$lib/components/ui/segmented';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';

  let {
    projectSlug,
    family,
  }: {
    projectSlug: string;
    family: 'chat' | 'decision';
  } = $props();

  const options: ReadonlyArray<{ value: 'chat' | 'decision'; label: string }> = [
    { value: 'chat', label: 'Chat' },
    { value: 'decision', label: 'Decision' },
  ];

  function handleValueChange(next: 'chat' | 'decision'): void {
    if (next === family) return;
    void goto(
      next === 'decision'
        ? workspaceProjectRoutes.providerDecisions(projectSlug)
        : workspaceProjectRoutes.providers(projectSlug),
    );
  }
</script>

<Segmented
  value={family}
  {options}
  ariaLabel="Provider kind"
  onValueChange={handleValueChange}
/>
