<script lang="ts">
  import type { Snippet } from 'svelte';
  import DetailSummary from '$lib/components/shell/DetailSummary.svelte';

  let {
    title,
    backHref,
    backLabel = 'Back to MCP gateway',
    icon,
    badges,
    metadata,
    actions,
  }: {
    title: string;
    backHref: string;
    backLabel?: string;
    icon: Snippet;
    badges?: Snippet;
    metadata: Snippet;
    actions?: Snippet;
  } = $props();
</script>

<DetailSummary {title} {backHref} {backLabel} {icon} {badges} {metadata} {actions} />
