import { stableStringify } from '@provon/telemetry-schema';

export function hash(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

export { stableStringify };

export function stableIds(prefix: string, values: readonly unknown[]): string[] {
  const seen = new Map<string, number>();
  return values.map((value) => {
    const base = `${prefix}:${hash(stableStringify(value))}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}:${count}`;
  });
}

export function stableSpanRowId(span: { trace_id: string; span_id: string }): string {
  return `span:${hash(`${span.trace_id}:${span.span_id}`)}`;
}
