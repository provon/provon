<script lang="ts">
  import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
  import GitBranch from '@lucide/svelte/icons/git-branch';
  import Cpu from '@lucide/svelte/icons/cpu';
  import FileUp from '@lucide/svelte/icons/file-up';
  import FileDown from '@lucide/svelte/icons/file-down';
  import Copy from '@lucide/svelte/icons/copy';
  import Eye from '@lucide/svelte/icons/eye';
  import Pause from '@lucide/svelte/icons/pause';
  import type { GuardrailRulesController } from './guardrail-rules-controller.svelte';

  /**
   * The guardrails overflow commands shared by the wide toolbar menu and the
   * narrow PageToolbar overflow menu. `quickActions` adds Models for the
   * narrow menu, where the labeled chips are folded away. Per-rule testing
   * lives on each card, so there is no global "test all rules" entry.
   */
  let { c, quickActions = false }: { c: GuardrailRulesController; quickActions?: boolean } = $props();
</script>

{#if quickActions}
  <DropdownMenu.Item class="cursor-pointer gap-2 text-label" onSelect={() => c.openModelSettings()}>
    <Cpu class="size-3.5 shrink-0" />
    Models
  </DropdownMenu.Item>
  <DropdownMenu.Separator />
{/if}

<DropdownMenu.Item class="cursor-pointer gap-2 text-label" onSelect={() => c.requestBulk('observe')}>
  <Eye class="size-3.5 shrink-0" />
  Observe all rules
</DropdownMenu.Item>
<DropdownMenu.Item class="cursor-pointer gap-2 text-label" onSelect={() => c.requestBulk('pause')}>
  <Pause class="size-3.5 shrink-0" />
  Pause all rules
</DropdownMenu.Item>
<DropdownMenu.Separator />
<DropdownMenu.CheckboxItem
  class="cursor-pointer gap-2 text-label"
  checked={c.parallelChecksEnabled}
  onCheckedChange={(checked) => c.setParallelChecks(checked)}
>
  <GitBranch class="size-3.5 shrink-0" />
  Parallel checks
</DropdownMenu.CheckboxItem>
<DropdownMenu.Separator />
<DropdownMenu.Item class="cursor-pointer gap-2 text-label" onSelect={() => c.openImport()}>
  <FileUp class="size-3.5" />
  Import JSON…
</DropdownMenu.Item>
<DropdownMenu.Item class="cursor-pointer gap-2 text-label" onSelect={c.exportProfile}>
  <FileDown class="size-3.5" />
  Export JSON
</DropdownMenu.Item>
<DropdownMenu.Item class="cursor-pointer gap-2 text-label" onSelect={() => void c.copyProfile()}>
  <Copy class="size-3.5" />
  Copy JSON
</DropdownMenu.Item>
