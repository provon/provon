import {
  OBSERVABILITY_METRIC_DEFINITIONS,
  OBSERVABILITY_VIEW_DECLARATIONS,
  SPANS_VIEW_DECLARATION,
} from '../views/registry.js';
import type { DashboardViewId, ViewDeclaration } from './definition.js';

export const SPANS_VIEW: ViewDeclaration = SPANS_VIEW_DECLARATION;

export const DASHBOARD_VIEW_DECLARATIONS: Record<DashboardViewId, ViewDeclaration> = {
  ...OBSERVABILITY_VIEW_DECLARATIONS,
};

export const DASHBOARD_VIEW_IDS = Object.keys(DASHBOARD_VIEW_DECLARATIONS) as DashboardViewId[];

export const DASHBOARD_METRIC_DEFINITIONS = {
  ...OBSERVABILITY_METRIC_DEFINITIONS,
};
