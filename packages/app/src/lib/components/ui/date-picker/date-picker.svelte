<script lang="ts">
  import { Button } from '$lib/components/ui/button/index.js';
  import * as Popover from '$lib/components/ui/popover/index.js';
  import { Calendar } from '$lib/components/ui/calendar/index.js';
  import CalendarIcon from '@lucide/svelte/icons/calendar';
  import { parseDate, type DateValue } from '@internationalized/date';

  let {
    value = $bindable(''),
    placeholder = 'Select date...',
    onchange,
  }: {
    value?: string;
    placeholder?: string;
    onchange?: (val: string) => void;
  } = $props();

  let dateValue = $derived.by<DateValue | undefined>(() => {
    if (!value) return undefined;
    try {
      return parseDate(value);
    } catch {
      return undefined;
    }
  });

  function handleSelect(newDate: DateValue | undefined) {
    const nextVal = newDate ? newDate.toString() : '';
    value = nextVal;
    onchange?.(nextVal);
  }
</script>

<Popover.Root>
  <Popover.Trigger>
    <Button
      variant="outline"
      class="h-8 w-full justify-start bg-input/20 dark:bg-input/30 text-left font-normal text-xs px-2"
    >
      <CalendarIcon class="mr-1.5 size-3.5 text-muted-foreground" />
      <span class={value ? 'text-foreground' : 'text-muted-foreground'}>
        {value || placeholder}
      </span>
    </Button>
  </Popover.Trigger>
  <Popover.Content class="w-auto p-0" side="bottom" align="start">
    <Calendar
      type="single"
      value={dateValue as never}
      onValueChange={(val: unknown) => handleSelect(val as DateValue | undefined)}
    />
  </Popover.Content>
</Popover.Root>
