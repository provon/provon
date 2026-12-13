import type { GatewayProviderKeyManagementRecord } from '@provon/gateway/providers/keys';
import type { GatewayProviderOption } from '$lib/gateway/provider-catalog';
import type { DiscoveredGatewayModel } from '$lib/api/gateway';

export interface DiscoveryRow {
  id: string;
  label: string;
  /** Already effective on this key (enabled binding, or catalog model in All mode). */
  added: boolean;
}

export function normalizeModelId(id: string): string {
  return id.trim().toLowerCase();
}

/**
 * Enabled binding ids for a Specific-mode key. Returns null for an All-mode key
 * (no enabled bindings), where every catalog model is effective.
 */
export function enabledBindingIds(key: GatewayProviderKeyManagementRecord): Set<string> | null {
  const enabled = key.modelBindings
    .filter((binding) => binding.enabled)
    .map((binding) => normalizeModelId(binding.gatewayModelId));
  return enabled.length > 0 ? new Set(enabled) : null;
}

export function isModelAdded(
  key: GatewayProviderKeyManagementRecord,
  provider: GatewayProviderOption | null | undefined,
  modelId: string,
): boolean {
  const normalized = normalizeModelId(modelId);
  const enabled = enabledBindingIds(key);
  if (enabled) return enabled.has(normalized);
  // All mode: the static catalog set is effective even without bindings.
  return provider?.models.some((model) => normalizeModelId(model.id) === normalized) ?? false;
}

export function buildDiscoveryRows(
  models: readonly DiscoveredGatewayModel[],
  key: GatewayProviderKeyManagementRecord,
  provider: GatewayProviderOption | null | undefined,
): DiscoveryRow[] {
  const seen = new Set<string>();
  const rows: DiscoveryRow[] = [];
  for (const model of models) {
    const id = model.id.trim();
    if (!id) continue;
    const key2 = normalizeModelId(id);
    if (seen.has(key2)) continue;
    seen.add(key2);
    rows.push({
      id,
      label: model.label?.trim() || id,
      added: isModelAdded(key, provider, id),
    });
  }
  return rows;
}

/** Merge manual ids into the selected set, de-duplicating against rows. */
export function mergeManualModels(
  manual: readonly string[],
  existing: readonly string[],
): string[] {
  const seen = new Set(existing.map(normalizeModelId));
  const result = [...existing];
  for (const raw of manual) {
    const id = raw.trim();
    if (!id) continue;
    const normalized = normalizeModelId(id);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(id);
  }
  return result;
}

/**
 * Render an upstream discovery failure as concise, wrap-safe text.
 *
 * Providers (e.g. OpenAI) return a JSON body whose `error.message` echoes the
 * masked key with a very long run of `*`; showing that verbatim both leaks an
 * unbreakable token that forces a horizontal scrollbar and dumps raw JSON on
 * the user. We unwrap nested JSON envelopes, collapse mask runs, and remove the
 * echoed key object while preserving the actionable sentence and URL.
 */
export function formatDiscoveryErrorMessage(
  raw: unknown,
  fallback = 'Model discovery failed.',
): string {
  const text = typeof raw === 'string' ? raw : raw == null ? '' : String(raw);
  if (!text.trim()) return fallback;
  const message = sanitizeProviderMessage(unwrapJsonMessage(text.trim()));
  return message || fallback;
}

function unwrapJsonMessage(text: string): string {
  let current = text;
  // The backend envelope and the upstream body can each be JSON; unwrap a few
  // layers until we reach a human sentence.
  for (let depth = 0; depth < 3; depth += 1) {
    if (!/^[[{]/.test(current)) break;
    let parsed: unknown;
    try {
      parsed = JSON.parse(current);
    } catch {
      break;
    }
    const extracted = extractMessageField(parsed);
    if (typeof extracted !== 'string' || !extracted.trim()) break;
    current = extracted;
    if (!/^[[{]/.test(current.trim())) break;
  }
  return current;
}

function extractMessageField(parsed: unknown): string | null {
  if (!parsed || typeof parsed !== 'object') return null;
  const obj = parsed as Record<string, unknown>;
  const error = obj.error;
  if (error && typeof error === 'object') {
    const errorObj = error as Record<string, unknown>;
    if (typeof errorObj.message === 'string') return errorObj.message;
  }
  if (typeof error === 'string') return error;
  if (typeof obj.message === 'string') return obj.message;
  return null;
}

function sanitizeProviderMessage(message: string): string {
  return (
    message
      // Collapse long provider-masked key runs (OpenAI echoes dozens of '*').
      .replace(/\*{3,}/g, '***')
      // Drop the echoed {"apiKey":"***"} fragment embedded in the message.
      .replace(/\{[^{}]*"?apiKey"?[^{}]*\}/gi, '(API key redacted)')
      // Collapse runs of spaces/tabs while keeping intentional line breaks.
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/[ \t]*\n[ \t]*/g, '\n')
      .trim()
  );
}

export function selectedNewModelIds(
  rows: readonly DiscoveryRow[],
  selected: ReadonlySet<string>,
  manualIds: readonly string[],
): string[] {
  const fromRows = rows.filter((row) => !row.added && selected.has(row.id)).map((row) => row.id);
  const rowIds = new Set(rows.map((row) => normalizeModelId(row.id)));
  const manual = manualIds.filter((id) => !rowIds.has(normalizeModelId(id)));
  return mergeManualModels(manual, fromRows);
}

/** Rows the user can still select; already-added rows are locked/disabled. */
export function selectableDiscoveryRows(rows: readonly DiscoveryRow[]): DiscoveryRow[] {
  return rows.filter((row) => !row.added);
}

export interface DiscoverySelectionSummary {
  selectableCount: number;
  selectedCount: number;
  allSelected: boolean;
  someSelected: boolean;
}

/** Tri-state selection summary for a (possibly filtered) set of rows. */
export function discoverySelectionSummary(
  rows: readonly DiscoveryRow[],
  checked: ReadonlySet<string>,
): DiscoverySelectionSummary {
  const selectable = selectableDiscoveryRows(rows);
  const selectedCount = selectable.reduce(
    (count, row) => (checked.has(row.id) ? count + 1 : count),
    0,
  );
  return {
    selectableCount: selectable.length,
    selectedCount,
    allSelected: selectable.length > 0 && selectedCount === selectable.length,
    someSelected: selectedCount > 0 && selectedCount < selectable.length,
  };
}

/**
 * Backend `enableModels` rejects more than 200 ids per request
 * (`MAX_MODELS_PER_REQUEST` in provider-model-discovery). Keep the client batch
 * size in lock-step so Select all over a large catalog never hits 400.
 */
export const ENABLE_MODELS_BATCH_SIZE = 200;

/** Split ids into ordered batches of at most `size` (default 200). */
export function chunkModelIds(
  ids: readonly string[],
  size: number = ENABLE_MODELS_BATCH_SIZE,
): string[][] {
  if (size <= 0) throw new Error('batch size must be positive');
  const chunks: string[][] = [];
  for (let index = 0; index < ids.length; index += size) {
    chunks.push(ids.slice(index, index + size));
  }
  return chunks;
}

/**
 * Immutably add/remove every selectable id in `rows` (e.g. the filtered set or
 * the whole discovery result) from the selection set.
 */
export function setDiscoveryRowsSelected(
  rows: readonly DiscoveryRow[],
  checked: ReadonlySet<string>,
  select: boolean,
): Set<string> {
  const next = new Set(checked);
  for (const row of rows) {
    if (row.added) continue;
    if (select) next.add(row.id);
    else next.delete(row.id);
  }
  return next;
}
