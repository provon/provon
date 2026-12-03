<script lang="ts">
  import ChartColumn from '@lucide/svelte/icons/chart-column';
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';

  let {
    show = $bindable(true),
    label,
  }: {
    show?: boolean;
    /** Volume name used in the item label, e.g. "traces volume". */
    label: string;
  } = $props();
</script>

<DropdownMenu.Item
  class="cursor-pointer gap-2 text-label"
  onclick={() => (show = !show)}
>
  <ChartColumn class="size-3.5" />
  <span>{show ? `Hide ${label}` : `Show ${label}`}</span>
</DropdownMenu.Item>
