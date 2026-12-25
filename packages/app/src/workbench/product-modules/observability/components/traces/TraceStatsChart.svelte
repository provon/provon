<script lang="ts">
  import type { TraceStats, TraceStatsBucket } from '@provon/observability/trace-summary/read-model';
  import VolumeStatsChart, {
    type VolumePoint,
  } from '$lib/components/data-views/VolumeStatsChart.svelte';

  let {
    stats,
    loading = false,
    error = null,
  }: {
    stats: TraceStats | null;
    loading?: boolean;
    error?: string | null;
  } = $props();

  const points = $derived.by((): VolumePoint[] => {
    if (!stats || stats.bucket_ms <= 0) return [];
    const buckets = new Map<number, TraceStatsBucket>(
      stats.buckets.map((bucket) => [bucket.bucket_start_ms, bucket]),
    );
    const result: VolumePoint[] = [];
    for (let time = stats.start_ms; time <= stats.end_ms; time += stats.bucket_ms) {
      const bucket = buckets.get(time);
      const total = bucket?.trace_count ?? 0;
      const errors = bucket?.error_trace_count ?? 0;
      result.push({ time, total, errors, success: Math.max(0, total - errors) });
    }
    return result;
  });
</script>

<VolumeStatsChart
  title="Sessions by start time"
  itemLabel="session"
  {points}
  rangeStart={stats?.start_ms ?? 0}
  rangeEnd={stats?.end_ms ?? 0}
  series={[
    { key: 'success', label: 'Success', color: 'var(--success)', dotClass: 'bg-success' },
    { key: 'errors', label: 'Errors', color: 'var(--color-destructive)', dotClass: 'bg-destructive' },
  ]}
  {loading}
  {error}
  emptyMessage="No session statistics available."
  preferenceKey="provon:sessions:stats-expanded"
/>
