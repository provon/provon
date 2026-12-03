import type { Component } from 'svelte';
import ListChevronsDownUp from '@lucide/svelte/icons/list-chevrons-down-up';
import TextAlignJustify from '@lucide/svelte/icons/text-align-justify';
import ListChevronsUpDown from '@lucide/svelte/icons/list-chevrons-up-down';
import UnfoldVertical from '@lucide/svelte/icons/unfold-vertical';
import type { RowHeight } from './types';

type IconComponent = Component<{ class?: string; strokeWidth?: number }>;

export interface RowHeightOption {
  value: RowHeight;
  label: string;
  icon: IconComponent;
}

/**
 * The row-height choices, shared by `RowHeightMenu` and by consoles that fold
 * row height into their own overflow menu on narrow layouts. Keeping one list
 * means the two entry points can never drift apart.
 */
export const defaultRowHeight: RowHeight = 'small';

export const rowHeightOptions: RowHeightOption[] = [
  { value: defaultRowHeight, label: 'Low', icon: ListChevronsDownUp as unknown as IconComponent },
  { value: 'medium', label: 'Medium', icon: TextAlignJustify as unknown as IconComponent },
  { value: 'large', label: 'High', icon: ListChevronsUpDown as unknown as IconComponent },
  { value: 'xlarge', label: 'Extra High', icon: UnfoldVertical as unknown as IconComponent },
];
