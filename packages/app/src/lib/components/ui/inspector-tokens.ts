/**
 * Shared visual language for floating inspector/config panels.
 *
 * These tokens are the single source of truth for sectioned config panels used
 * by inspectors and the dashboard widget editor, so both panels read as the
 * same visual language.
 */

/** Vertical rhythm for a single labelled field. */
export const INSPECTOR_FIELD_CLASS = 'space-y-1.5';

/** Label above a field control. */
export const INSPECTOR_LABEL_CLASS = 'text-caption font-medium text-muted-foreground';

/** Full-width control (Select trigger, Input) sizing inside an inspector. */
export const INSPECTOR_CONTROL_CLASS =
  '!h-8 min-h-8 w-full rounded-md px-2.5 text-label shadow-none';

/** Input variant of {@link INSPECTOR_CONTROL_CLASS} (no vertical padding). */
export const INSPECTOR_INPUT_CLASS = `${INSPECTOR_CONTROL_CLASS} py-0`;

/** A flat section; sections are separated by spacing, not cards or dividers. */
export const INSPECTOR_SECTION_CLASS = 'space-y-3';

/** Section title row. */
export const INSPECTOR_SECTION_TITLE_CLASS = 'text-label font-semibold text-foreground';
