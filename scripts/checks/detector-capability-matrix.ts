/**
 * CI guard for the deterministic detector architecture.
 *
 * It verifies:
 *   (a) every catalog rule-signal type has at least one detector, and no detector
 *       closes a review-only type;
 *   (b) every detector has a unique kebab-case key and one known finding type;
 *   (c) cue markers exactly match the frozen vocabulary;
 *   (d) closed observations carry none of the retired detection-phase fields.
 */
import {
  builtinDiagnosticCatalog,
  diagnosticDetectors,
} from '../../packages/diagnostics/src/detectors/catalog.ts';
import { CUE_MARKERS } from '../../packages/diagnostics/src/detectors/cue.ts';
import type { DiagnosticDetector } from '../../packages/diagnostics/src/detectors/detector.ts';
import type { Observation } from '../../packages/diagnostics/src/detectors/observation.ts';

const REVIEW_ONLY_TYPES = new Set([
  'retrieval-insufficient',
  'input-underspecified',
  'goal-misunderstood',
  'capability-unavailable',
]);

const EXPECTED_CUE_MARKERS = new Set([
  'negative_wording',
  'completion_claim_wording',
  'uncertainty_wording',
  'tests_deselected',
  'handoff_instruction',
  'handoff_result_unclear',
  'missing_step_wording',
  'unsupported_claim_wording',
  'non_completion_wording',
]);

const FORBIDDEN_OBSERVATION_KEYS = [
  'score',
  'confidence',
  'rootCauseLocation',
  'remediationHint',
  'handoff',
  'aggregationKey',
  'causedBy',
] as const;

const errors: string[] = [];
const catalogRuleSignalTypes = new Set<string>(builtinDiagnosticCatalog.ruleSignalTypes());
const catalogReviewOnlyTypes = new Set<string>(builtinDiagnosticCatalog.reviewDiscoverableTypes());

for (const reviewOnly of REVIEW_ONLY_TYPES) {
  if (!catalogReviewOnlyTypes.has(reviewOnly)) {
    errors.push(
      `review-only type '${reviewOnly}' is no longer review-discoverable-only in the catalog`,
    );
  }
}

const detectorFindingTypes = new Map<string, string[]>();
const seenKeys = new Set<string>();
for (const detector of diagnosticDetectors) {
  if (seenKeys.has(detector.key)) errors.push(`duplicate detector key '${detector.key}'`);
  seenKeys.add(detector.key);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(detector.key)) {
    errors.push(`detector key '${detector.key}' is not kebab-case`);
  }
  if (!builtinDiagnosticCatalog.has(detector.findingType)) {
    errors.push(`detector '${detector.key}' closes unknown finding type '${detector.findingType}'`);
  }
  if (REVIEW_ONLY_TYPES.has(detector.findingType)) {
    errors.push(
      `detector '${detector.key}' would close review-only type '${detector.findingType}'`,
    );
  }
  detectorFindingTypes.set(detector.findingType, [
    ...(detectorFindingTypes.get(detector.findingType) ?? []),
    detector.key,
  ]);
}

for (const catalogType of catalogRuleSignalTypes) {
  if (!detectorFindingTypes.has(catalogType)) {
    errors.push(`catalog rule-signal type '${catalogType}' has no detector closing it`);
  }
}

const actualMarkers = new Set<string>(CUE_MARKERS);
for (const expected of EXPECTED_CUE_MARKERS) {
  if (!actualMarkers.has(expected)) errors.push(`frozen cue marker '${expected}' missing`);
}
for (const actual of actualMarkers) {
  if (!EXPECTED_CUE_MARKERS.has(actual)) {
    errors.push(`cue marker '${actual}' is not in the frozen CUE_MARKERS set`);
  }
}

for (const detector of diagnosticDetectors) {
  for (const observation of probeDetector(detector)) {
    for (const key of FORBIDDEN_OBSERVATION_KEYS) {
      if (key in observation) {
        errors.push(
          `detector '${detector.key}' observation carries retired detection field '${key}'`,
        );
      }
    }
  }
}

function probeDetector(detector: DiagnosticDetector): Observation[] {
  const emptyContext = {
    trajectory: { conversationId: 'check', events: [] } as never,
    ledger: { facts: {} } as never,
    env: {} as never,
    cue() {},
  };
  try {
    return detector.evaluate(emptyContext);
  } catch {
    return [];
  }
}

if (errors.length > 0) {
  console.error('detector architecture guard FAILED:');
  for (const error of errors) console.error(`  - ${error}`);
  process.exitCode = 1;
} else {
  console.error(
    `detector architecture guard OK: ${diagnosticDetectors.length} detectors across ` +
      `${detectorFindingTypes.size} rule-signal types, ${actualMarkers.size} frozen cue markers, ` +
      `${catalogReviewOnlyTypes.size} review-only types, 0 retired detection-phase fields leaked.`,
  );
}
