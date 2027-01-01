type ChartRow = Record<string, unknown>;

function amount(row: ChartRow): number {
  const number = Number(row.metric_value);
  return Number.isFinite(number) ? Math.max(0, number) : 0;
}

export function distributionRows(
  grouped: ChartRow[],
  totals: ChartRow[],
  remainderLabel = 'Other',
  groupLabel: (value: string) => string = (value) => value,
) {
  const groupTotals = new Map<string, number>();
  const assignedByTime = new Map<number, number>();
  const amountsByTime = new Map<number, Map<string, number>>();
  for (const row of grouped) {
    const value = amount(row);
    if (value <= 0) continue;
    const name = groupLabel(String(row.group_key ?? 'Unknown'));
    const time = Number(row.time_key);
    const byName = amountsByTime.get(time) ?? new Map<string, number>();
    byName.set(name, (byName.get(name) ?? 0) + value);
    amountsByTime.set(time, byName);
    groupTotals.set(name, (groupTotals.get(name) ?? 0) + value);
    assignedByTime.set(time, (assignedByTime.get(time) ?? 0) + value);
  }
  const trend = [...amountsByTime].flatMap(([time_key, amounts]) =>
    [...amounts].map(([group_key, metric_value]) => ({ time_key, group_key, metric_value })),
  );

  let remainder = remainderLabel;
  while (groupTotals.has(remainder)) remainder += ' ·';
  const remainderRows = totals.flatMap((row) => {
    const total = amount(row);
    const value = total - (assignedByTime.get(Number(row.time_key)) ?? 0);
    return value > total * 1e-10
      ? [{ time_key: row.time_key, group_key: remainder, metric_value: value }]
      : [];
  });
  const share = [...groupTotals.entries()]
    .sort(
      ([leftName, left], [rightName, right]) => right - left || leftName.localeCompare(rightName),
    )
    .map(([group_key, metric_value]) => ({ group_key, metric_value }));
  if (remainderRows.length > 0) {
    share.push({
      group_key: remainder,
      metric_value: remainderRows.reduce((sum, row) => sum + row.metric_value, 0),
    });
  }

  // Seed the series order from the share so colors are identical in both plots.
  const firstTime = totals[0]?.time_key ?? trend[0]?.time_key;
  const orderedTrend = [
    ...share.map(({ group_key }) => ({ group_key, time_key: firstTime, metric_value: 0 })),
    ...trend,
    ...remainderRows,
  ];
  // Keep empty buckets on the date axis.
  if (share.length > 0) {
    const present = new Set(orderedTrend.map((row) => Number(row.time_key)));
    for (const row of totals) {
      if (!present.has(Number(row.time_key))) {
        orderedTrend.push({
          group_key: share[0]!.group_key,
          time_key: row.time_key,
          metric_value: 0,
        });
      }
    }
  }
  return { share, trend: orderedTrend };
}
