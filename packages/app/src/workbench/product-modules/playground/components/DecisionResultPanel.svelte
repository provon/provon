<script lang="ts">
  import { Segmented } from '$lib/components/ui/segmented';
  import type {
    SystemOneAnswer,
    SystemOneChoiceAnswer,
    SystemOneResponse,
    SystemOneScoreAnswer,
  } from '@provon/gateway/providers/systemone/types';
  import type {
    DecisionRequestBody,
    DecisionRunMetrics,
  } from '../client/decision-state.svelte';
  import Loader2 from '@lucide/svelte/icons/loader-2';

  let {
    result,
    resultRaw,
    request,
    error,
    running,
    metrics,
  }: {
    result: SystemOneResponse | null;
    resultRaw: string | null;
    request: DecisionRequestBody | null;
    error: string | null;
    running: boolean;
    metrics: DecisionRunMetrics | null;
  } = $props();

  type ResultView = 'preview' | 'json';
  let view = $state<ResultView>('preview');
  const viewOptions: ReadonlyArray<{ value: ResultView; label: string }> = [
    { value: 'preview', label: 'Preview' },
    { value: 'json', label: 'JSON' },
  ];

  const answers = $derived(result ? Object.entries(result.answers) : []);

  function percent(value: number): string {
    return `${(Math.max(0, Math.min(1, value)) * 100).toFixed(1)}%`;
  }

  function width(value: number): string {
    return `${Math.max(0, Math.min(1, value)) * 100}%`;
  }

  function confidenceOf(answer: SystemOneAnswer): number | null {
    const value = (answer as Record<string, unknown>).confidence;
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }

  function noulValue(answer: SystemOneAnswer): number {
    const value = (answer as Record<string, unknown>).noul;
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
  }

  function asChoice(answer: SystemOneAnswer): SystemOneChoiceAnswer {
    return answer as SystemOneChoiceAnswer;
  }

  function asScore(answer: SystemOneAnswer): SystemOneScoreAnswer {
    return answer as SystemOneScoreAnswer;
  }

  function questionCriteria(key: string): unknown {
    return request?.questions[key]?.criteria;
  }

  function choiceLabel(key: string, answer: SystemOneChoiceAnswer): string {
    const criteria = questionCriteria(key);
    if (criteria && typeof criteria === 'object' && !Array.isArray(criteria)) {
      const label = (criteria as Record<string, unknown>)[answer.choice];
      if (typeof label === 'string' && label.trim()) return label;
    }
    return answer.choice;
  }

  function choiceDescription(key: string, answer: SystemOneChoiceAnswer): string | null {
    return choiceLabel(key, answer) === answer.choice ? null : answer.choice;
  }

  interface DistributionRow {
    key: string;
    label: string;
    value: number;
    selected: boolean;
  }

  function choiceRows(key: string, answer: SystemOneChoiceAnswer): DistributionRow[] {
    return Object.entries(answer.probabilities ?? {})
      .sort((left, right) => right[1] - left[1])
      .map(([optionKey, value]) => ({
        key: optionKey,
        label: choiceLabel(key, { ...answer, choice: optionKey }),
        value,
        selected: optionKey === answer.choice,
      }));
  }

  function scoreValue(answer: SystemOneScoreAnswer): number {
    const value = Number(answer.score);
    return Number.isFinite(value) ? value : 0;
  }

  function scoreLevelLabel(answer: SystemOneScoreAnswer): string {
    const index = Math.round(scoreValue(answer));
    return answer.legend?.[String(index)] ?? scoreValue(answer).toString();
  }

  function scoreRows(answer: SystemOneScoreAnswer): DistributionRow[] {
    const selectedIndex = String(Math.round(scoreValue(answer)));
    return Object.entries(answer.probabilities ?? {}).map(([level, value]) => ({
      key: level,
      label: answer.legend?.[level] ?? level,
      value,
      selected: level === selectedIndex,
    }));
  }

  function typeLabel(type: string): string {
    if (type === 'noul') return 'Yes / No';
    if (type === 'choice') return 'Choice';
    if (type === 'score') return 'Score';
    return type;
  }

  function formatDuration(ms: number): string {
    return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`;
  }
</script>

{#snippet bar(value: number)}
  <div class="h-1 w-full overflow-hidden rounded-full bg-muted">
    <div class="h-full rounded-full bg-foreground/60" style={`width: ${width(value)}`}></div>
  </div>
{/snippet}

{#snippet distribution(rows: DistributionRow[])}
  <ul class="space-y-1.5">
    {#each rows as row (row.key)}
      <li class="flex items-center gap-2">
        <span
          class="size-1.5 shrink-0 rounded-full {row.selected ? 'bg-foreground' : 'bg-transparent'}"
          aria-hidden="true"
        ></span>
        <span class="min-w-0 flex-1 truncate text-label {row.selected ? 'font-medium' : 'text-muted-foreground'}">
          {row.label}
        </span>
        <span class="w-14 shrink-0 text-right font-mono text-caption tabular-nums text-muted-foreground">
          {percent(row.value)}
        </span>
        <span class="w-24 shrink-0">{@render bar(row.value)}</span>
      </li>
    {/each}
  </ul>
{/snippet}

<section class="flex min-h-[320px] min-w-0 flex-col rounded-lg border border-border bg-card @[46rem]:min-h-0">
  <div class="flex h-10 shrink-0 items-center justify-between gap-2 px-3">
    <h2 class="text-label font-medium">Result</h2>
    <Segmented bind:value={view} options={viewOptions} ariaLabel="Result view" />
  </div>

  <div class="flex-1 overflow-visible p-3 @[46rem]:min-h-0 @[46rem]:overflow-y-auto" aria-live="polite">
    {#if error}
      <div class="rounded-lg border border-destructive/30 bg-destructive/[0.04] p-3" role="alert">
        <p class="text-label font-medium text-destructive">Decision failed</p>
        <p class="mt-1 whitespace-pre-wrap break-words text-caption text-destructive">
          {error}
        </p>
      </div>
    {:else if running}
      <div class="flex h-full min-h-48 items-center justify-center gap-2 text-body text-muted-foreground">
        <Loader2 class="size-4 animate-spin" />
        Running decision
      </div>
    {:else if !result}
      <div class="flex h-full min-h-48 items-center justify-center text-center">
        <p class="text-body text-muted-foreground">Run to see results.</p>
      </div>
    {:else if view === 'json'}
      <pre class="whitespace-pre-wrap break-words font-mono text-caption leading-5 text-foreground">{resultRaw ?? JSON.stringify(result, null, 2)}</pre>
    {:else}
      {#if answers.length === 0}
        <p class="text-body text-muted-foreground">No answers returned.</p>
      {:else}
        <div class="space-y-5">
          {#each answers as [key, answer] (key)}
            <div class="space-y-2">
            <div class="flex items-baseline justify-between gap-2">
              <span class="min-w-0 truncate font-mono text-caption text-muted-foreground" title={key}>
                {key}
              </span>
              <span class="shrink-0 text-caption text-muted-foreground">{typeLabel(answer.type)}</span>
            </div>

            {#if answer.type === 'noul'}
              {@const noul = noulValue(answer)}
              <div class="flex items-end gap-2">
                <span class="text-title-lg font-semibold leading-none tabular-nums">
                  {percent(noul)}
                </span>
                <span class="pb-0.5 text-caption text-muted-foreground">Yes probability</span>
              </div>
              {@render bar(noul)}
              {#if confidenceOf(answer) !== null}
                <p class="text-caption text-muted-foreground">
                  confidence {percent(confidenceOf(answer)!)}
                </p>
              {/if}
            {:else if answer.type === 'choice'}
              {@const choice = asChoice(answer)}
              <div>
                <p class="text-body font-medium">{choiceLabel(key, choice)}</p>
                {#if choiceDescription(key, choice)}
                  <p class="font-mono text-caption text-muted-foreground">
                    {choiceDescription(key, choice)}
                  </p>
                {/if}
              </div>
              {#if confidenceOf(answer) !== null}
                <p class="text-caption text-muted-foreground">
                  confidence {percent(confidenceOf(answer)!)}
                </p>
              {/if}
              {@render distribution(choiceRows(key, choice))}
            {:else if answer.type === 'score'}
              {@const score = asScore(answer)}
              <div class="flex items-end gap-2">
                <span class="text-title-lg font-semibold leading-none tabular-nums">
                  {scoreLevelLabel(score)}
                </span>
                <span class="pb-0.5 text-caption text-muted-foreground">
                  score {scoreValue(score).toFixed(2)}
                </span>
              </div>
              {#if confidenceOf(answer) !== null}
                <p class="text-caption text-muted-foreground">
                  confidence {percent(confidenceOf(answer)!)}
                </p>
              {/if}
              {@render distribution(scoreRows(score))}
            {:else}
              <pre class="whitespace-pre-wrap break-words rounded-md bg-muted/50 p-2 font-mono text-caption leading-5">{JSON.stringify(answer, null, 2)}</pre>
            {/if}
          </div>
        {/each}
      </div>
      {/if}
    {/if}
  </div>

  {#if result && metrics}
    <div
      class="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-border px-3 py-2 text-caption text-muted-foreground"
    >
      <span class="truncate" title={result.model}>{result.model}</span>
      <span aria-hidden="true">·</span>
      <span class="tabular-nums">{formatDuration(metrics.durationMs)}</span>
      {#if metrics.inputTokens !== null}
        <span aria-hidden="true">·</span>
        <span class="tabular-nums">{metrics.inputTokens.toLocaleString()} input tokens</span>
      {/if}
      {#if metrics.outputTokens !== null && metrics.outputTokens > 0}
        <span aria-hidden="true">·</span>
        <span class="tabular-nums">{metrics.outputTokens.toLocaleString()} output tokens</span>
      {/if}
    </div>
  {/if}
</section>
