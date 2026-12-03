/**
 * Derive the form-level "use deployment default review model" flag
 * from a loaded rule configuration.
 *
 * The domain treats `configuration.reviewModel === null` as "use the
 * deployment-default model" (see `packages/diagnostics/diagnostic-rules.ts`,
 * which normalizes `model?.trim() || null`). The UI must round-trip that null
 * faithfully instead of substituting a concrete model id.
 */
export function deriveUseDefaultReviewModel(config: { reviewModel: string | null }): boolean {
  return config.reviewModel === null;
}

/**
 * Build the `reviewModel` field for an update-rule-configuration payload from
 * the popover's form state. Production rules always run the reviewed-diagnosis
 ** flow, so there is no per-rule mode toggle:
 *
 * - `useDefaultModel === true`  => null (deployment default model)
 * - otherwise                   => the trimmed concrete model id, or null
 *   when the user left the field empty
 */
export function resolveReviewModelUpdate(input: {
  useDefaultModel: boolean;
  reviewModel: string;
}): string | null {
  if (input.useDefaultModel) return null;
  return input.reviewModel.trim() || null;
}
