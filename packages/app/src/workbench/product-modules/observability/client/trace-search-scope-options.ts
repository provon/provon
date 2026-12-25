/**
 * Presentational option list for the trace search-scope selector. Kept next to
 * the pure {@link TraceSearchMode} logic but separate from it so the server
 * loader can import the logic without pulling in Svelte icon components.
 */
import type { SearchModeSelectorOption } from '$lib/components/ui/search-mode-selector/SearchModeSelector.svelte';
import ArrowLeftRight from '@lucide/svelte/icons/arrow-left-right';
import FileInput from '@lucide/svelte/icons/file-input';
import FileOutput from '@lucide/svelte/icons/file-output';
import Hash from '@lucide/svelte/icons/hash';
import MessagesSquare from '@lucide/svelte/icons/messages-square';
import Type from '@lucide/svelte/icons/type';
import UserRound from '@lucide/svelte/icons/user-round';
import type { TraceSearchMode } from '$lib/observability/trace-search-scope';

export interface TraceSearchScopeOption extends SearchModeSelectorOption {
  value: TraceSearchMode;
  /** Placeholder shown in the search box while this scope is active. */
  placeholder: string;
}

export const traceSearchScopeOptions: TraceSearchScopeOption[] = [
  {
    value: 'trace-id',
    label: 'Trace ID',
    menuLabel: 'Trace ID',
    icon: Hash,
    placeholder: 'Search trace IDs...',
  },
  {
    value: 'span-id',
    label: 'Span ID',
    menuLabel: 'Span ID',
    icon: Hash,
    placeholder: 'Search span IDs...',
  },
  {
    value: 'user-id',
    label: 'User ID',
    menuLabel: 'User ID',
    icon: UserRound,
    placeholder: 'Search user IDs...',
  },
  {
    value: 'conversation-id',
    label: 'Conversation ID',
    menuLabel: 'Conversation ID',
    icon: MessagesSquare,
    placeholder: 'Search conversation IDs...',
  },
  {
    value: 'span-name',
    label: 'Span Name',
    menuLabel: 'Span Name',
    icon: Type,
    placeholder: 'Search span names...',
  },
  {
    value: 'operation-name',
    label: 'Operation Name',
    menuLabel: 'Operation Name',
    icon: Type,
    placeholder: 'Search operation names...',
  },
  {
    value: 'input',
    label: 'Input',
    menuLabel: 'Input',
    icon: FileInput,
    placeholder: 'Search request inputs...',
  },
  {
    value: 'output',
    label: 'Output',
    menuLabel: 'Output',
    icon: FileOutput,
    placeholder: 'Search response outputs...',
  },
  {
    value: 'all',
    label: 'All fields',
    menuLabel: 'All fields',
    icon: ArrowLeftRight,
    placeholder: 'Search sessions, users, prompts, inputs...',
  },
];
