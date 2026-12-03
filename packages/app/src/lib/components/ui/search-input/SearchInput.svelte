<script lang="ts">
  import { onMount, type ComponentProps, type Snippet } from 'svelte';
  import Search from '@lucide/svelte/icons/search';
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import { Input } from '$lib/components/ui/input';
  import { cn } from '$lib/utils';

  type SearchInputSize = 'sm' | 'md';
  type SearchInputProps = Omit<
    ComponentProps<typeof Input>,
    'class' | 'files' | 'ref' | 'size' | 'type' | 'value'
  > & {
    value?: string;
    placeholder?: string;
    size?: SearchInputSize;
    autofocus?: boolean;
    /** Swaps the leading search icon for a spinner to signal an in-flight query. */
    loading?: boolean;
    containerClass?: string;
    inputClass?: string;
    iconClass?: string;
    trailing?: Snippet;
  };

  let {
    value = $bindable(''),
    placeholder = 'Search...',
    size = 'sm',
    autofocus = false,
    loading = false,
    containerClass = '',
    inputClass = '',
    iconClass = '',
    trailing,
    name = 'search',
    autocomplete = 'off',
    autocapitalize = 'none',
    spellcheck = false,
    enterkeyhint = 'search',
    ...inputProps
  }: SearchInputProps = $props();

  let inputRef = $state<HTMLInputElement | null>(null);

  const heightClass = $derived(size === 'sm' ? 'h-8' : 'h-9');
  const textClass = $derived(size === 'sm' ? 'text-label' : 'text-subhead');

  onMount(() => {
    if (autofocus) inputRef?.focus();
  });
</script>

<div
  class={cn(
    'group/search flex min-w-0 max-w-full items-center overflow-hidden rounded-full border border-input bg-card transition-[border-color,background-color,box-shadow]',
    'hover:border-foreground/20 focus-within:border-ring focus-within:bg-card focus-within:ring-2 focus-within:ring-ring/20',
    heightClass,
    containerClass,
  )}
>
  <div class="relative flex h-full min-w-0 flex-1 items-center">
    {#if loading}
      <LoaderCircle
        class={cn('pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground transition-colors group-focus-within/search:text-foreground', iconClass)}
        aria-hidden="true"
      />
    {:else}
      <Search class={cn('pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground transition-colors group-focus-within/search:text-foreground', iconClass)} />
    {/if}
    <Input
      type="search"
      bind:ref={inputRef}
      class={cn(
        'h-full w-full rounded-none border-0 bg-transparent pl-9 pr-3 shadow-none placeholder:text-muted-foreground focus-visible:ring-0 focus-visible:ring-offset-0',
        textClass,
        inputClass,
      )}
      {autocomplete}
      {autocapitalize}
      {enterkeyhint}
      {name}
      {placeholder}
      {spellcheck}
      autocorrect="off"
      aria-autocomplete="none"
      data-1p-ignore
      data-lpignore="true"
      data-bwignore
      data-form-type="other"
      bind:value
      {...inputProps}
    />
  </div>
  {#if trailing}
    <div class="flex h-full min-w-0 shrink items-center pr-2">
      {@render trailing()}
    </div>
  {/if}
</div>
