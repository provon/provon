<script lang="ts">
  import { Segmented } from '$lib/components/ui/segmented';

  export type DataPresentationMode = 'formatted' | 'json';

  const OPTIONS = [
    { value: 'formatted', label: 'Formatted' },
    { value: 'json', label: 'JSON' },
  ] as const;

  let {
    value = $bindable<DataPresentationMode>('formatted'),
    ariaLabel = 'Data presentation mode',
    class: className,
  }: {
    value?: DataPresentationMode;
    ariaLabel?: string;
    class?: string;
  } = $props();
</script>

<Segmented bind:value options={OPTIONS} {ariaLabel} class={className} />
