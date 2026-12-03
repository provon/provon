import {
  DEFAULT_LOGS_TABLE,
  DEFAULT_METRICS_TABLE,
  DEFAULT_SPANS_TABLE,
  DEFAULT_TRACE_SUMMARIES_TABLE,
  DEFAULT_USAGE_FACTS_TABLE,
} from './table-names.js';

export interface TelemetryOrgTables {
  readonly namespace: string;
  readonly spansTable: string;
  readonly logsTable: string;
  readonly metricsTable: string;
  readonly traceSummariesTable: string;
  readonly usageFactsTable: string;
}

export interface TelemetryOrgTableNames {
  readonly spansTable?: string;
  readonly logsTable?: string;
  readonly metricsTable?: string;
  readonly traceSummariesTable?: string;
  readonly usageFactsTable?: string;
}

const ICEBERG_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_$]*$/;

function stableIdFingerprint(value: string): string {
  let hash = 5381;
  for (const ch of value) {
    hash = ((hash * 33) ^ ch.charCodeAt(0)) >>> 0;
  }
  return hash.toString(36);
}

/**
 * Authoritative, stable organization-id → Iceberg namespace mapping. Iceberg
 * identifiers are `[A-Za-z_][A-Za-z0-9_$]*`; opaque provider ids commonly contain
 * `-`, spaces, or start with a digit. Ingest, query and retention all call this
 * one function, so a raw id always resolves to the same legal storage namespace;
 * there is no private per-deployment alias and no dual-name mapping.
 *
 * Already-legal ids are returned unchanged. Invalid ids are transliterated to
 * `[A-Za-z_][A-Za-z0-9_$]*` form with a deterministic fingerprint suffix, which
 * keeps distinct ids apart without introducing a new identifier scheme. An empty
 * id remains a programming error.
 */
export function telemetryOrgNamespace(organizationId: string): string {
  const raw = organizationId.trim();
  if (!raw) throw new Error('Telemetry organization id is required');
  if (ICEBERG_IDENTIFIER.test(raw)) return raw;

  let base = raw.replace(/[^A-Za-z0-9_$]+/g, '_').replace(/^_+|_+$/g, '');
  if (!base) base = 'org';
  if (/^[0-9$]/.test(base)) base = `_${base}`;
  const prefix = base.slice(0, 24).replace(/_+$/, '');
  return `${prefix}_${stableIdFingerprint(raw)}`;
}

/** Backward-compatible alias kept for existing neutral call sites. */
export const normalizeTelemetryNamespace = telemetryOrgNamespace;

export interface ResolvedTelemetryOrgNamespace {
  readonly namespace: string;
  readonly normalized: boolean;
}

/**
 * Resolves the storage namespace and reports whether the raw id required
 * normalization. Persist and query using `namespace`; never invent a private
 * alias beside it.
 */
export function resolveTelemetryOrgNamespace(
  organizationId: string,
): ResolvedTelemetryOrgNamespace {
  const raw = organizationId.trim();
  const namespace = telemetryOrgNamespace(raw);
  return { namespace, normalized: namespace !== raw };
}

export function telemetryOrgTables(
  organizationId: string,
  input: TelemetryOrgTableNames = {},
): TelemetryOrgTables {
  const namespace = telemetryOrgNamespace(organizationId);
  return {
    namespace,
    spansTable: qualifyTelemetryOrgTable(namespace, input.spansTable ?? DEFAULT_SPANS_TABLE),
    logsTable: qualifyTelemetryOrgTable(namespace, input.logsTable ?? DEFAULT_LOGS_TABLE),
    metricsTable: qualifyTelemetryOrgTable(namespace, input.metricsTable ?? DEFAULT_METRICS_TABLE),
    traceSummariesTable: qualifyTelemetryOrgTable(
      namespace,
      input.traceSummariesTable ?? DEFAULT_TRACE_SUMMARIES_TABLE,
    ),
    usageFactsTable: qualifyTelemetryOrgTable(
      namespace,
      input.usageFactsTable ?? DEFAULT_USAGE_FACTS_TABLE,
    ),
  };
}

export function qualifyTelemetryOrgTable(namespace: string, table: string): string {
  const trimmedTable = table.trim();
  if (!trimmedTable) throw new Error('Telemetry table name is required');
  if (trimmedTable.includes('.')) return trimmedTable;
  return `${namespace}.${trimmedTable}`;
}
