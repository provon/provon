<script lang="ts">
  import { cn } from '$lib/utils/cn';
  import { projectIcon } from './project-icon';

  let { seed, class: className = '' }: { seed: string; class?: string } = $props();
  const icon = $derived(projectIcon(seed));
</script>

<svg
  viewBox="0 0 24 24"
  class={cn('block size-5 shrink-0 overflow-hidden rounded-md', className)}
  aria-hidden="true"
  focusable="false"
>
  <rect width="24" height="24" fill={icon.color} />
  <g transform={`rotate(${icon.rotation} 12 12)`}>
    <path
      d={icon.paths[0]}
      fill={`color-mix(in oklab, ${icon.color} 60%, var(--identity-foreground))`}
    />
    <path
      d={icon.paths[1]}
      fill={`color-mix(in oklab, ${icon.color} 22%, var(--identity-foreground))`}
    />
  </g>
</svg>
