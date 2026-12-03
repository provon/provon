/**
 * Generic configuration-driven types shared by EntityDataTable and FacetedFilterSidebar.
 *
 * `Row` is the consumer-defined view-model row interface. Consumers provide:
 * - a `ColumnSpec<Row>` list to describe table columns
 * - a `FacetSpec<Row>` list to describe sidebar facets
 *
 * These types replace the previous `EntityTableRow` union and 11 hard-coded
 * facet props.
 */

export type RowHeight = 'small' | 'medium' | 'large' | 'xlarge';

export interface FilterOption {
  value: string;
  label: string;
  count: number;
  /**
   * Rendered muted and non-interactive. Used for structurally present options
   * that currently have no matches (e.g. a Findings filter with zero matching
   * rows in an empty state), so the facet explains itself instead
   * of disappearing. A selected option is never disabled by the consumer.
   */
  disabled?: boolean;
}

export interface ActiveFilterSummary {
  id: string;
  label: string;
  value: string;
  kind: 'search' | 'date' | 'facet' | 'condition';
  facetId?: string;
  facetValue?: string;
  conditionIndex?: number;
}

/**
 * Shape of selected facet values keyed by facet id.
 * Each facet maintains its own array of currently selected values.
 */
export type FacetState = Record<string, string[]>;

/**
 * Describes a single table column. Pure declarative metadata —
 * cell rendering is delegated to the consumer's `cellContent` snippet.
 */
export interface ColumnSpec<Row> {
  /** Stable column identifier; matches the id received by `cellContent`. */
  id: string;
  /** Header label shown in the table head. */
  label: string;
  /** Right-align numeric columns. */
  numeric?: boolean;
  /** Initial visibility when the consumer asks for the default visible set. */
  defaultVisible?: boolean;
  /** Optional preferred column width (px). Falls back to a generic default. */
  size?: number;
  /** Predicate used by built-in filtering to decide whether a row matches one of the facet values. */
  match?: (row: Row, value: string) => boolean;
}

/**
 * Describes a single sidebar facet. Both options and matching are computed
 * by the view-model so the sidebar can stay completely generic.
 */
export interface FacetSpec<Row> {
  /** Stable facet identifier; matches the key used in `FacetState`. */
  id: string;
  /** Section title rendered above the checkbox list. */
  title: string;
  /** Currently available options (typically derived from the row set). */
  options: FilterOption[];
  /** Predicate used by the view-model to filter rows by selected values. */
  match?: (row: Row, selected: readonly string[]) => boolean;
}

/**
 * Server-controlled pagination contract. When supplied to EntityDataTable,
 * rows are rendered as-is, `total` comes from the server, and page changes
 * are reported through callbacks instead of slicing locally.
 */
export interface ServerPagination {
  page: number;
  pageSize: number;
  total: number | null;
  hasNextPage?: boolean;
  loading?: boolean;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
}
