<script lang="ts" generics="Value extends string">
  import { RadioGroup as RadioGroupPrimitive } from 'bits-ui';
  import { cn } from '$lib/utils';
  import * as Tooltip from '$lib/components/ui/tooltip';

  let {
    value = $bindable(),
    options,
    ariaLabel,
    class: className,
    onValueChange,
  }: {
    value: Value;
    options: ReadonlyArray<{
      value: Value;
      label: string;
      description?: string;
      disabled?: boolean;
    }>;
    ariaLabel: string;
    class?: string;
    onValueChange?: (value: Value) => void;
  } = $props();

  function handleValueChange(nextValue: string): void {
    value = nextValue as Value;
    onValueChange?.(value);
  }
</script>

<Tooltip.Provider delayDuration={300}>
  <RadioGroupPrimitive.Root
    orientation="horizontal"
    {value}
    onValueChange={handleValueChange}
    aria-label={ariaLabel}
    class={cn(
      'flex h-8 w-fit items-center rounded-full border border-border/80 bg-muted p-0.5 text-label',
      className,
    )}
  >
    {#each options as option (option.value)}
      <Tooltip.Root disableCloseOnTriggerClick>
        <Tooltip.Trigger>
          {#snippet child({ props })}
            <RadioGroupPrimitive.Item
              {...props}
              value={option.value}
              disabled={option.disabled}
              class={cn(
                'inline-flex h-full shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-full border border-transparent px-3',
                'text-muted-foreground outline-none transition-colors duration-150 ease-out hover:bg-card/60 hover:text-foreground active:bg-card/80',
                'focus-visible:ring-2 focus-visible:ring-ring/30',
                'data-[state=checked]:border-border data-[state=checked]:bg-card data-[state=checked]:text-foreground data-[state=checked]:shadow-xs data-[state=checked]:hover:bg-card',
                'disabled:cursor-not-allowed disabled:opacity-50',
              )}
            >
              {option.label}
            </RadioGroupPrimitive.Item>
          {/snippet}
        </Tooltip.Trigger>
        {#if option.description}
          <Tooltip.Content side="bottom" sideOffset={6} class="max-w-64 text-caption">
            {option.description}
          </Tooltip.Content>
        {/if}
      </Tooltip.Root>
    {/each}
  </RadioGroupPrimitive.Root>
</Tooltip.Provider>
