import type { ObservabilityViewId, ViewDeclaration } from './definition.js';
import { toDashboardViewDeclaration } from './metadata.js';
import { FINDINGS_OBSERVABILITY_VIEW } from './findings.js';
import { SPANS_OBSERVABILITY_VIEW } from './spans.js';

export const SPANS_VIEW_DECLARATION = toDashboardViewDeclaration(SPANS_OBSERVABILITY_VIEW);
export const FINDINGS_VIEW_DECLARATION = toDashboardViewDeclaration(FINDINGS_OBSERVABILITY_VIEW);

export const OBSERVABILITY_VIEW_DECLARATIONS: Record<ObservabilityViewId, ViewDeclaration> = {
  spans: SPANS_VIEW_DECLARATION,
  findings: FINDINGS_VIEW_DECLARATION,
};

export const OBSERVABILITY_METRIC_DEFINITIONS = SPANS_VIEW_DECLARATION.metrics;
