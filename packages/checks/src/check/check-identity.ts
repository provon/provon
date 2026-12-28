import { hashChecksId } from '../identities/derived.js';
import { pinnedReviewModel } from '../review/model-route.js';
import { checkTrajectoryHashInput } from '../trajectory/projection.js';
import { lexiconFingerprint } from '../lexicon/types.js';
import { CONVERSATION_CHECK_POLICY_VERSION } from '../versions.js';
import type { CheckTrajectory } from '../trajectory/model.js';
import type { ConversationCheckOptions } from './types.js';

export function hashCheckInput(input: {
  trajectory: CheckTrajectory;
  options: ConversationCheckOptions;
  minScore: number;
}): string {
  return hashChecksId('ckev', [
    JSON.stringify({
      policyVersion: CONVERSATION_CHECK_POLICY_VERSION,
      trajectory: checkTrajectoryHashInput(input.trajectory),
      options: {
        minScore: input.minScore,
        minCheckConfidence: input.options.minCheckConfidence ?? null,
        reviewModel: pinnedReviewModel(input.options.reviewModel),
        categoryKeys: input.options.categoryKeys ?? null,
        categoryPolicies: input.options.categoryPolicies ?? null,
        profile: input.options.profile ?? 'reviewed-check',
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
  return hashChecksId('cken', [lexiconFingerprint(env.lexicon as never), safeJson(env.settings)]);
}

export function hashReviewKey(input: {
  checkInputHash: string;
  /** Effective review route; an unpinned review uses `auto` (Auto Router). */
  model: string;
  schemaVersion: string;
  /**
   * Review-bundle policy version. The cache must key on this too: a stale bundle
   * under the old policy shape must never be reused after the policy version
   * changes. Precedence over the informal "bump the schema to invalidate" note.
   */
  bundlePolicyVersion: string;
}): string {
  return hashChecksId('ckrw', [
    input.checkInputHash,
    input.model,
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
