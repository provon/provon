/**
 * Small numeric helpers shared by the rule-card numeric controls
 * (stepper, quota presets, stepped slider). All rule thresholds are whole
 * numbers on the guardrail wire; diagnostic ratios are unit floats handled
 * by their own rounding in the editor.
 */

/** A curated numeric tier shown as a preset chip. */
export interface NumberPreset {
  value: number;
  label: string;
  description?: string;
}

/** Parse a whole-number input string; empty or non-integer text yields null. */
export function parseWholeNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) return null;
  return parsed;
}

/** Clamp a value to an inclusive integer range. */
export function clampWholeNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  const rounded = Math.trunc(value);
  return Math.min(max, Math.max(min, rounded));
}

/** Round a unit-interval ratio to the slider step (two decimals). */
export function roundUnitRatio(value: number, step = 0.05): number {
  const steps = Math.round(value / step);
  return Math.round(steps * step * 100) / 100;
}

/** Format a unit ratio (0..1) as a whole percentage string. */
export function formatPercent(value: number): string {
  if (!Number.isFinite(value)) return '0%';
  return `${Math.round(value * 100)}%`;
}
