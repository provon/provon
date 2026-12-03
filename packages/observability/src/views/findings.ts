import type { ObservabilityViewDeclaration } from './metadata.js';

/**
 * Diagnostic Findings view. Data-source neutral: this declaration only names
 * the fields and facets a Findings widget can query; the diagnostics domain
 * supplies the rows through its own query service.
 */
export const FINDINGS_OBSERVABILITY_VIEW = {
  id: 'findings',
  label: 'Diagnostic Findings',
  metrics: {
    open_findings: {
      id: 'open_findings',
      label: 'Open Findings',
      valueFormat: 'number',
      improvementDirection: 'decrease',
      aggregationKind: 'additive',
    },
  },
  dimensions: {
    finding: {
      id: 'finding',
      label: 'Finding',
      valueType: 'string',
      cardinality: 'high',
      defaultLimit: 10,
      drilldownFilter: 'finding',
    },
    severity: {
      id: 'severity',
      label: 'Severity',
      valueType: 'string',
      cardinality: 'low',
    },
    category: {
      id: 'category',
      label: 'Category',
      valueType: 'string',
      cardinality: 'medium',
    },
  },
  filterColumns: {
    severity: {
      id: 'severity',
      label: 'Severity',
      valueType: 'string',
      operators: ['eq', 'neq'],
      suggestedValues: ['critical', 'high', 'medium', 'low', 'info'],
    },
    queue: {
      id: 'queue',
      label: 'Queue',
      valueType: 'string',
      operators: ['eq', 'neq'],
      suggestedValues: ['active', 'resolved', 'ignored'],
    },
    category: {
      id: 'category',
      label: 'Category',
      valueType: 'string',
      operators: ['eq', 'contains'],
    },
  },
} as const satisfies ObservabilityViewDeclaration;
