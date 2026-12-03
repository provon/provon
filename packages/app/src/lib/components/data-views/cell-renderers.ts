import type { RowHeight } from './types';

/**
 * Pure formatting helpers shared by table cell renderers.
 * Extracted from the previous monolithic EntityDataTable.svelte so any
 * consumer's `cellContent` snippet can reuse them.
 */

export const EMPTY_TABLE_VALUE = '-';

export function cleanText(text: string | null | undefined): string {
  if (!text) return EMPTY_TABLE_VALUE;
  return text.replace(/\n/g, ' ').replace(/\s+/g, ' ').trim() || EMPTY_TABLE_VALUE;
}

/**
 * Whether a text value carries preview-worthy content.
 * Mirrors the empty-check inside JsonHoverPreview so callers can skip
 * binding a hover card when there is nothing to preview.
 */
export function hasContent(text: string | null | undefined): boolean {
  return cleanText(text) !== EMPTY_TABLE_VALUE;
}

export function shortText(text: string | null | undefined, length = 80): string {
  const clean = cleanText(text);
  if (clean === EMPTY_TABLE_VALUE || clean.length <= length) return clean;
  return `${clean.substring(0, length)}...`;
}

export function shortId(value: string | null | undefined): string {
  if (!value) return EMPTY_TABLE_VALUE;
  if (value.length <= 14) return value;
  return `${value.slice(0, 7)}…${value.slice(-5)}`;
}

export function compactNumber(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return plainValue(value);
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(2)}K`;
  return String(value);
}

export function plainValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return EMPTY_TABLE_VALUE;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : EMPTY_TABLE_VALUE;
  if (typeof value === 'string') return value.trim().length > 0 ? value : EMPTY_TABLE_VALUE;
  if (Array.isArray(value)) return value.length > 0 ? value.join(', ') : EMPTY_TABLE_VALUE;
  return String(value);
}

export function labelize(value: string): string {
  return value.replace(/_/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
}

export function rowHeightCellClass(value: RowHeight): string {
  if (value === 'small') return 'h-9 py-1 align-middle';
  if (value === 'medium') return 'h-16 py-2 align-top whitespace-normal';
  if (value === 'large') return 'h-28 py-2 align-top whitespace-normal';
  return 'h-56 py-2.5 align-top whitespace-normal'; // xlarge
}

export function textPreviewClass(value: RowHeight): string {
  const baseClass = 'max-w-full overflow-hidden leading-5';
  if (value === 'small') return `${baseClass} block whitespace-nowrap text-ellipsis`;
  if (value === 'medium')
    return `${baseClass} line-clamp-3 max-h-[calc(1.25rem*3)] whitespace-normal [overflow-wrap:anywhere]`;
  if (value === 'large')
    return `${baseClass} line-clamp-[5] max-h-[calc(1.25rem*5)] whitespace-normal [overflow-wrap:anywhere]`;
  return `${baseClass} line-clamp-[10] max-h-[calc(1.25rem*10)] whitespace-normal [overflow-wrap:anywhere]`;
}
