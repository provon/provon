<script lang="ts">
  import { goto } from '$app/navigation';
  import { Segmented } from '$lib/components/ui/segmented';
  import { workspaceProjectRoutes } from '$lib/workspace/project-routes';

  let {
    projectSlug,
    mode,
  }: {
    projectSlug: string;
    mode: 'chat' | 'decision';
  } = $props();

  const options: ReadonlyArray<{ value: 'chat' | 'decision'; label: string }> = [
    { value: 'chat', label: 'Chat' },
    { value: 'decision', label: 'Decision' },
  ];

  function handleValueChange(next: 'chat' | 'decision'): void {
    if (next === mode) return;
    void goto(
      next === 'decision'
        ? workspaceProjectRoutes.playgroundDecisions(projectSlug)
        : workspaceProjectRoutes.playground(projectSlug),
    );
  }
</script>

<Segmented
  value={mode}
  {options}
  ariaLabel="Playground mode"
  onValueChange={handleValueChange}
/>
