import type { EvidenceRequirements } from '../taxonomy/category.js';
import type { FindingType, FindingTypeDescriptor } from '../taxonomy/finding-types.js';
import { FINDING_TYPE_DESCRIPTORS } from '../taxonomy/finding-types.js';
import type { DiagnosticDetector } from './detector.js';
import { incoherentAnswerDetectors } from './incoherent-answer/detectors.js';
import { safetyPolicyBlockDetectors } from './safety-policy-block/detectors.js';
import { repetitionNoProgressDetectors } from './repetition-no-progress/detectors.js';
import { runtimeInterruptionDetectors } from './runtime-interruption/detectors.js';
import { constraintViolatedDetectors } from './constraint-violated/detectors.js';
import { invalidToolPreconditionDetectors } from './invalid-tool-precondition/detectors.js';
import { toolResultMisreadDetectors } from './tool-result-misread/detectors.js';
import { unsupportedClaimDetectors } from './unsupported-claim/detectors.js';
import { planStepOmittedDetectors } from './plan-step-omitted/detectors.js';
import { capabilityMismatchDetectors } from './capability-mismatch/detectors.js';

/**
 * Runtime definition for one finding type: its static taxonomy descriptor plus
 * whether deterministic detectors can close it. Concrete detector registration
 * belongs to the separate {@link diagnosticDetectors} registry below.
 */
export interface FindingTypeDefinition extends FindingTypeDescriptor {
  /**
   * True when a deterministic detector family closes this category — a rule-signal
   * category. False means the type is **review-discoverable only**: the
   * structured model may propose it under whole_trajectory, but no mechanical
   * observation ever closes it.
   */
  ruleSignal: boolean;
}

/**
 * Immutable detector registry consumed by diagnosis and review projection.
 *
 * The catalog lists EVERY built-in type (so review discovery can propose
 * review-discoverable-only types); {@link DiagnosticCatalog.ruleSignalTypes}
 * is the authoritative set of categories a detector family closes.
 */
export interface DiagnosticCatalog {
  get(type: string): FindingTypeDefinition | null;
  list(): readonly FindingTypeDefinition[];
  has(type: string): boolean;
  /** Types with at least one deterministic detector family closing them. */
  ruleSignalTypes(): readonly FindingType[];
  /** Types the model may discover under whole_trajectory but no detector closes. */
  reviewDiscoverableTypes(): readonly FindingType[];
}

/**
 * The categories a detector family closes. Mirrors the ten families
 * assembled in {@link diagnosticDetectors}.
 */
const RULE_SIGNAL_TYPES: ReadonlySet<string> = new Set([
  'plan-step-omitted',
  'constraint-violated',
  'capability-mismatch',
  'invalid-tool-precondition',
  'tool-result-misread',
  'unsupported-claim',
  'safety-policy-block',
  'runtime-interruption',
  'incoherent-answer',
  'repetition-no-progress',
]);

/**
 * The deterministic detection registry: every migrated family's detectors,
 * in catalog order.
 *
 * Each family owns `src/detectors/<family>/detectors.ts`; this registry assembles
 * those family registries in one deterministic order.
 * After the Wave-2 cutover this is the ONLY detector source the diagnosis pipeline
 * runs: the legacy per-detector catalog loop is gone, and `runDetectors()` over
 * this registry is the live detection path on both the rule-signals and the
 * reviewed-diagnosis profiles.
 */
export const diagnosticDetectors: readonly DiagnosticDetector[] = [
  ...incoherentAnswerDetectors,
  ...safetyPolicyBlockDetectors,
  ...repetitionNoProgressDetectors,
  ...runtimeInterruptionDetectors,
  ...constraintViolatedDetectors,
  ...invalidToolPreconditionDetectors,
  ...toolResultMisreadDetectors,
  ...unsupportedClaimDetectors,
  ...planStepOmittedDetectors,
  ...capabilityMismatchDetectors,
];

function freezeDefinition(descriptor: FindingTypeDescriptor): FindingTypeDefinition {
  return Object.freeze({
    ...descriptor,
    ruleSignal: RULE_SIGNAL_TYPES.has(descriptor.type),
    publication: Object.freeze({ ...descriptor.publication }),
    review: Object.freeze({
      ...descriptor.review,
      requiredSupportingRoles: Object.freeze([...descriptor.review.requiredSupportingRoles]),
      allowedReclassifyTo: Object.freeze([...descriptor.review.allowedReclassifyTo]),
      ...(descriptor.review.evidenceRequirements
        ? {
            evidenceRequirements: freezeEvidenceRequirements(
              descriptor.review.evidenceRequirements,
            ),
          }
        : {}),
      ...(descriptor.review.discoveryEvidenceRequirements
        ? {
            discoveryEvidenceRequirements: freezeEvidenceRequirements(
              descriptor.review.discoveryEvidenceRequirements,
            ),
          }
        : {}),
    }),
  });
}

function freezeEvidenceRequirements(requirements: EvidenceRequirements): EvidenceRequirements {
  return Object.freeze({
    requiresRoles: Object.freeze([...requirements.requiresRoles]),
    minimumSupportingFacts: requirements.minimumSupportingFacts,
    confusableWith: Object.freeze([...requirements.confusableWith]),
    rejectIf: Object.freeze([...requirements.rejectIf]),
  });
}

function createDiagnosticCatalog(descriptors: readonly FindingTypeDescriptor[]): DiagnosticCatalog {
  const ordered = Object.freeze(descriptors.map(freezeDefinition));
  const byType = new Map<string, FindingTypeDefinition>();
  for (const definition of ordered) {
    if (byType.has(definition.type)) throw new Error(`Duplicate finding type: ${definition.type}`);
    byType.set(definition.type, definition);
  }
  for (const definition of ordered) {
    for (const target of definition.review.allowedReclassifyTo) {
      if (!byType.has(target)) {
        throw new Error(`Unknown reclassification target ${target} for ${definition.type}`);
      }
    }
  }
  const ruleSignalTypes = Object.freeze(
    ordered.filter((definition) => definition.ruleSignal).map((definition) => definition.type),
  );
  const reviewDiscoverableTypes = Object.freeze(
    ordered.filter((definition) => !definition.ruleSignal).map((definition) => definition.type),
  );
  return Object.freeze({
    get: (type: string) => byType.get(type) ?? null,
    list: () => ordered,
    has: (type: string) => byType.has(type),
    ruleSignalTypes: () => ruleSignalTypes,
    reviewDiscoverableTypes: () => reviewDiscoverableTypes,
  });
}

export const builtinDiagnosticCatalog = createDiagnosticCatalog(FINDING_TYPE_DESCRIPTORS);

export function builtinDiagnostic(type: string): FindingTypeDefinition {
  const definition = builtinDiagnosticCatalog.get(type);
  if (!definition) throw new Error(`Unknown finding type: ${type}`);
  return definition;
}
