<script lang="ts">
  import { Segmented } from '$lib/components/ui/segmented';
  import type { DiagnosticRule } from '@provon/diagnostics/rules/definitions';
  import {
    NOISE_LEVELS,
    noiseLevel,
    type NoiseLevelId,
  } from './diagnostic-coverage';

  let {
    rules,
    busy = false,
    onNoiseChange,
  }: {
    rules: DiagnosticRule[];
    busy?: boolean;
    onNoiseChange: (level: NoiseLevelId) => Promise<void> | void;
  } = $props();

  const noise = $derived(noiseLevel(rules));
</script>

<section>
  <div class="flex items-center justify-between gap-3">
    <span class="flex items-center gap-2 text-caption font-medium text-foreground">
      Sensitivity
      {#if noise === 'custom'}
        <span class="text-micro font-normal text-muted-foreground">Custom</span>
      {/if}
    </span>
    <Segmented
      value={noise}
      options={NOISE_LEVELS.map((level) => ({
        value: level.id,
        label: level.label,
        description: level.hint,
        disabled: busy,
      }))}
      ariaLabel="Sensitivity"
      class="h-7"
      onValueChange={(value) => void onNoiseChange(value as NoiseLevelId)}
    />
  </div>
</section>
