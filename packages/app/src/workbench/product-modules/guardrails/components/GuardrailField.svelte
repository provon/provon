<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Label } from '$lib/components/ui/label';
  import { cn } from '$lib/utils';

  /**
   * One labelled control in a guardrail configuration grid. Helpers stay in the
   * label tooltip so the panel reads as controls rather than prose.
   */
  let {
    label,
    for: htmlFor,
    helper,
    class: className,
    children,
  }: {
    label: string;
    for?: string;
    helper?: string;
    class?: string;
    children: Snippet;
  } = $props();
</script>

<div class={cn('grid min-w-0 content-start gap-1.5', className)}>
  <Label class="text-caption font-normal text-muted-foreground" for={htmlFor} title={helper}>
    {label}
  </Label>
  {@render children()}
</div>
