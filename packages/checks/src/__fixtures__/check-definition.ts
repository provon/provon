import type { CheckCatalog, FindingTypeDefinition } from '../detectors/catalog.js';
import type { CategoryPublicationPolicy, ReviewFamily } from '../taxonomy/category.js';
import type {
  CategoryCausalRole,
  FindingAttribution,
  FindingReviewPolicy,
  FindingStage,
} from '../taxonomy/finding-types.js';

export interface CheckDefinitionFixtureOptions {
  stage?: FindingStage;
  attribution?: FindingAttribution;
  causalRole?: CategoryCausalRole;
  reviewFamily?: ReviewFamily;
  publication?: Partial<CategoryPublicationPolicy>;
  review?: Partial<FindingReviewPolicy>;
}

/** Complete finding-type definition for isolated check tests. */
export function checkDefinitionFixture(
  type: string,
  options: CheckDefinitionFixtureOptions = {},
): FindingTypeDefinition {
  return {
    type,
    label: type,
    description: `${type} test check`,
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
      reviewQuestion: 'Is this check supported by the evidence?',
      confirmationCriteria: 'Confirm only when the evidence supports the check.',
      requiredSupportingRoles: [],
      allowedReclassifyTo: [],
      ...options.review,
    }),
  };
}

/** Ordered catalog for isolated check tests; runtime uses the builtin catalog only. */
export function checkCatalogFixture(definitions: readonly FindingTypeDefinition[]): CheckCatalog {
  const ordered = Object.freeze([...definitions]);
  const byType = new Map(ordered.map((definition) => [definition.type, definition]));
  if (byType.size !== ordered.length) throw new Error('Duplicate fixture definition');
  return {
    get: (type) => byType.get(type) ?? null,
    list: () => ordered,
    has: (type) => byType.has(type),
  };
}
