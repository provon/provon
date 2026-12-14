<script lang="ts">
  import { Input } from '$lib/components/ui/input';
  import { editablePriceKeys } from './provider-models-view';

  let {
    inputPrice = $bindable(''),
    outputPrice = $bindable(''),
    cacheReadPrice = $bindable(''),
    cacheWritePrice = $bindable(''),
    reasoningPrice = $bindable(''),
    disabled = false,
  }: {
    inputPrice?: string;
    outputPrice?: string;
    cacheReadPrice?: string;
    cacheWritePrice?: string;
    reasoningPrice?: string;
    disabled?: boolean;
  } = $props();

  function priceValue(key: string): string {
    if (key === 'input') return inputPrice;
    if (key === 'output') return outputPrice;
    if (key === 'cache_read_input') return cacheReadPrice;
    if (key === 'cache_creation_input') return cacheWritePrice;
    return reasoningPrice;
  }

  function setPriceValue(key: string, value: string): void {
    if (key === 'input') inputPrice = value;
    else if (key === 'output') outputPrice = value;
    else if (key === 'cache_read_input') cacheReadPrice = value;
    else if (key === 'cache_creation_input') cacheWritePrice = value;
    else reasoningPrice = value;
  }
</script>

<section class="space-y-2">
  <div>
    <p class="text-subhead font-medium">Price</p>
    <p class="text-caption text-muted-foreground">USD per 1M tokens. Optional.</p>
  </div>
  <div class="grid gap-2 sm:grid-cols-2">
    {#each editablePriceKeys.filter(([key]) => key === 'input' || key === 'output') as [key, label] (key)}
      <div class="space-y-1.5">
        <label class="text-label font-medium" for="model-price-{key}">{label}</label>
        <Input
          id="model-price-{key}"
          name="price_{key}"
          type="number"
          min="0"
          step="0.000001"
          value={priceValue(key)}
          disabled={disabled}
          class="h-8 rounded-md text-label shadow-none"
          placeholder="$ / 1M"
          oninput={(event) => setPriceValue(key, event.currentTarget.value)}
        />
      </div>
    {/each}
  </div>
  <details class="group/prices">
    <summary class="flex w-max cursor-pointer list-none items-center gap-1 text-label font-medium text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden">
      Cache and reasoning prices
    </summary>
    <div class="mt-2 grid gap-2 sm:grid-cols-3">
      {#each editablePriceKeys.filter(([key]) => !['input', 'output'].includes(key)) as [key, label] (key)}
        <div class="space-y-1.5">
          <label class="text-label font-medium" for="model-price-{key}">{label}</label>
          <Input
            id="model-price-{key}"
            name="price_{key}"
            type="number"
            min="0"
            step="0.000001"
            value={priceValue(key)}
            disabled={disabled}
            class="h-8 rounded-md text-label shadow-none"
            placeholder="$ / 1M"
            oninput={(event) => setPriceValue(key, event.currentTarget.value)}
          />
        </div>
      {/each}
    </div>
  </details>
</section>
