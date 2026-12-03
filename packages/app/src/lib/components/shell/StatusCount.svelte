<script lang="ts">
  import Icon from '$lib/components/ui/icon/Icon.svelte';
  import type { IconSource } from '$lib/components/ui/icon/icon-source';

  let {
    icon,
    value,
    total,
    ariaLabel,
  }: {
    icon: IconSource;
    value: number;
    total: number;
    ariaLabel: string;
  } = $props();
</script>

<span
  class="flex shrink-0 items-center gap-1.5 text-label text-muted-foreground tabular-nums"
  aria-label={ariaLabel}
>
  <Icon {icon} class="size-3.5 shrink-0" />
  <span class="font-medium text-foreground">{value}<span class="font-normal text-muted-foreground">/{total}</span></span>
</span>
