import type { DetectorEnvironment } from './types.js';
import type { DiagnosticTrajectory } from '../trajectory/model.js';
import type { Ledger } from '../facts/ledger-model.js';
import { buildCue } from './cue.js';
import type { EvidenceCue } from './cue.js';
import type { DiagnosticDetector, DetectorContext } from './detector.js';
import type { Observation, DetectedObservation, DetectionResult } from './observation.js';
import { publicationGateReason, terminalGateContext } from './publication-gates.js';

/** De-duplicate observations on the same category + signature + anchor. */
function dedupeObservations(observations: readonly Observation[]): Observation[] {
  const seen = new Set<string>();
  const out: Observation[] = [];
  for (const observation of observations) {
    const anchorId =
      observation.anchor?.eventId ??
      observation.evidenceRefs.find((ref) => ref.eventId)?.eventId ??
      '';
    const key = `${observation.categoryKey}:${observation.signature}:${anchorId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(observation);
  }
  return out;
}

function dedupeCues(cues: readonly EvidenceCue[]): EvidenceCue[] {
  const seen = new Set<string>();
  const out: EvidenceCue[] = [];
  for (const cue of cues) {
    if (seen.has(cue.id)) continue;
    seen.add(cue.id);
    out.push(cue);
  }
  return out;
}

/**
 * Run the deterministic detection layer: every detector closes what it can and
 * attaches neutral cues; the objective publication gates then partition closed
 * observations into rule-path `published` vs `withheld`. Cues are collected but
 * never gated into findings.
 */
export function runDetectors(
  detectors: readonly DiagnosticDetector[],
  trajectory: DiagnosticTrajectory,
  ledger: Ledger,
  env: DetectorEnvironment,
): DetectionResult {
  const observations: Observation[] = [];
  const cues: EvidenceCue[] = [];

  for (const detector of detectors) {
    const ctx: DetectorContext = {
      trajectory,
      ledger,
      env,
      cue: (input) => {
        cues.push(buildCue(trajectory, detector.key, input));
      },
    };
    observations.push(...detector.evaluate(ctx));
  }

  const terminal = terminalGateContext(trajectory);
  const published: DetectedObservation[] = [];
  const withheld: DetectedObservation[] = [];
  for (const observation of dedupeObservations(observations)) {
    const gateReason = publicationGateReason(observation, terminal);
    const detected: DetectedObservation = { ...observation, gateReason };
    if (gateReason) withheld.push(detected);
    else published.push(detected);
  }

  return { published, withheld, cues: dedupeCues(cues) };
}
