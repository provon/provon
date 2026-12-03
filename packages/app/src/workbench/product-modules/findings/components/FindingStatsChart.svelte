<script lang="ts">
  import type { FindingStats, FindingStatsBucket } from '@provon/diagnostics/findings/stats';
  import VolumeStatsChart, {
    type VolumePoint,
  } from '$lib/components/data-views/VolumeStatsChart.svelte';

  let {
    stats,
    loading = false,
    error = null,
  }: {
    stats: FindingStats | null;
    loading?: boolean;
    error?: string | null;
  } = $props();

  const points = $derived.by((): VolumePoint[] => {
    if (!stats || stats.bucketMs <= 0) return [];
    const buckets = new Map<number, FindingStatsBucket>(
      stats.buckets.map((bucket) => [bucket.bucketStartMs, bucket]),
    );
    const result: VolumePoint[] = [];
    for (let time = stats.startMs; time <= stats.endMs; time += stats.bucketMs) {
      const bucket = buckets.get(time);
      const total = bucket?.findingCount ?? 0;
      const high = bucket?.highSeverityCount ?? 0;
      result.push({ time, total, high, other: Math.max(0, total - high) });
    }
    return result;
  });
</script>

<VolumeStatsChart
  title="Findings by last detection"
  itemLabel="finding"
  {points}
  rangeStart={stats?.startMs ?? 0}
  rangeEnd={stats?.endMs ?? 0}
  series={[
    { key: 'other', label: 'Other', color: 'var(--color-chart-2)', dotClass: 'bg-chart-2' },
    { key: 'high', label: 'High severity', color: 'var(--color-destructive)', dotClass: 'bg-destructive' },
  ]}
  {loading}
  {error}
  emptyMessage="No finding statistics available."
  preferenceKey="provon:findings:stats-expanded"
/>
