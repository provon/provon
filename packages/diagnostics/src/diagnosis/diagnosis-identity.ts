import { hashDiagnosticsId } from '../identities/derived.js';
import { diagnosticTrajectoryHashInput } from '../trajectory/projection.js';
import { lexiconFingerprint } from '../lexicon/types.js';
import { CONVERSATION_DIAGNOSIS_POLICY_VERSION } from '../versions.js';
import type { DiagnosticTrajectory } from '../trajectory/model.js';
import type { ConversationDiagnosisOptions } from './types.js';

export function hashDiagnosisInput(input: {
  trajectory: DiagnosticTrajectory;
  options: ConversationDiagnosisOptions;
  minScore: number;
}): string {
  return hashDiagnosticsId('dgev', [
    JSON.stringify({
      policyVersion: CONVERSATION_DIAGNOSIS_POLICY_VERSION,
      trajectory: diagnosticTrajectoryHashInput(input.trajectory),
      options: {
        minScore: input.minScore,
        minDiagnosticConfidence: input.options.minDiagnosticConfidence ?? null,
        reviewModel: input.options.reviewModel ?? null,
        categoryKeys: input.options.categoryKeys ?? null,
        categoryPolicies: input.options.categoryPolicies ?? null,
        profile: input.options.profile ?? 'reviewed-diagnosis',
        reviewerDiscoveryPolicy: input.options.reviewerDiscoveryPolicy ?? 'candidates_only',
        envIdentity: input.options.envIdentity ?? 'default',
      },
    }),
  ]);
}

export function hashEnvIdentity(env: {
  readonly settings: unknown;
  readonly lexicon: {
    cues(table: string): readonly { id: string; pattern: RegExp; locale: string }[];
  };
}): string {
  return hashDiagnosticsId('dgen', [
    lexiconFingerprint(env.lexicon as never),
    safeJson(env.settings),
  ]);
}

export function hashReviewKey(input: {
  diagnosisInputHash: string;
  model: string | null;
  schemaVersion: string;
  /**
   * Review-bundle policy version. The cache must key on this too: a stale bundle
   * under the old policy shape must never be reused after the policy version
   * changes. Precedence over the informal "bump the schema to invalidate" note.
   */
  bundlePolicyVersion: string;
}): string {
  return hashDiagnosticsId('dgrw', [
    input.diagnosisInputHash,
    input.model ?? 'default',
    input.schemaVersion,
    input.bundlePolicyVersion,
  ]);
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? 'undefined';
  } catch {
    return 'unserializable';
  }
}
