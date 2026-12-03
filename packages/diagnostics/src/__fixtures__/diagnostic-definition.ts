import type { DiagnosticCatalog, FindingTypeDefinition } from '../detectors/catalog.js';
import type { CategoryPublicationPolicy, ReviewFamily } from '../taxonomy/category.js';
import type {
  CategoryCausalRole,
  FindingAttribution,
  FindingReviewPolicy,
  FindingStage,
} from '../taxonomy/finding-types.js';

export interface DiagnosticDefinitionFixtureOptions {
  stage?: FindingStage;
  attribution?: FindingAttribution;
  causalRole?: CategoryCausalRole;
  reviewFamily?: ReviewFamily;
  publication?: Partial<CategoryPublicationPolicy>;
  review?: Partial<FindingReviewPolicy>;
}

/** Complete finding-type definition for isolated diagnosis tests. */
export function diagnosticDefinitionFixture(
  type: string,
  options: DiagnosticDefinitionFixtureOptions = {},
): FindingTypeDefinition {
  return {
    type,
    label: type,
    description: `${type} test diagnostic`,
    stage: options.stage ?? 'execution',
    attribution: options.attribution ?? 'agent',
    causalRole: options.causalRole ?? 'root',
    primaryReviewFamily: options.reviewFamily ?? 'operation_state',
    publication: Object.freeze({
      minScore: 0,
      minConfidence: 0,
      requirePreciseEvidence: false,
      requireTerminalImpact: false,
      suppressIfRecovered: false,
      ...options.publication,
    }),
    review: Object.freeze({
      reviewQuestion: 'Is this diagnostic supported by the evidence?',
      confirmationCriteria: 'Confirm only when the evidence supports the diagnostic.',
      requiredSupportingRoles: [],
      allowedReclassifyTo: [],
      ...options.review,
    }),
  };
}

/** Ordered catalog for isolated diagnosis tests; runtime uses the builtin catalog only. */
export function diagnosticCatalogFixture(
  definitions: readonly FindingTypeDefinition[],
): DiagnosticCatalog {
  const ordered = Object.freeze([...definitions]);
  const byType = new Map(ordered.map((definition) => [definition.type, definition]));
  if (byType.size !== ordered.length) throw new Error('Duplicate fixture definition');
  return {
    get: (type) => byType.get(type) ?? null,
    list: () => ordered,
    has: (type) => byType.has(type),
  };
}
