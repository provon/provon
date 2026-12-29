<script lang="ts">
  import type { Snippet } from 'svelte';
  import DetailSummary from '$lib/components/shell/DetailSummary.svelte';

  let {
    title,
    backHref,
    backLabel = 'Back to MCP',
    onBack,
    icon,
    badges,
    metadata,
    actions,
  }: {
    title: string;
    backHref?: string;
    backLabel?: string;
    /** In-overlay drill-in: render a button that returns to the MCP list. */
    onBack?: () => void;
    icon: Snippet;
    badges?: Snippet;
    metadata: Snippet;
    actions?: Snippet;
  } = $props();
</script>

<DetailSummary {title} {backHref} {backLabel} {onBack} {icon} {badges} {metadata} {actions} />
