export interface AutoRefreshOption {
  /** Interval in seconds; `'0'` means auto-refresh is off. */
  value: string;
  label: string;
  /** Compact label used inside tight toolbars. */
  short: string;
}

/**
 * Shared auto-refresh interval choices for console toolbars. The dashboard
 * renders them as ghost-icon chrome (see `AutoRefreshIntervalMenu`); the data
 * table keeps its split outline control (see `AutoRefreshMenu`). Both must
 * present the same intervals, so the list lives here rather than being copied
 * per control.
 */
export const autoRefreshOptions: AutoRefreshOption[] = [
  { value: '0', label: 'Auto-refresh off', short: 'Off' },
  { value: '30', label: 'Every 30s', short: '30s' },
  { value: '60', label: 'Every 1m', short: '1m' },
  { value: '300', label: 'Every 5m', short: '5m' },
  { value: '900', label: 'Every 15m', short: '15m' },
];

/** Returns the selected option, falling back to the "off" option. */
export function findAutoRefreshOption(value: string): AutoRefreshOption {
  return autoRefreshOptions.find((option) => option.value === value) ?? autoRefreshOptions[0]!;
}
