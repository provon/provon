export const DEFAULT_LEAKAGE_THRESHOLD = 70;
/** Validates the optional threshold at settings write time. */
export function assertSystemPromptLeakParams(params: Record<string, unknown> | undefined): void {
  const threshold = params?.similarityThreshold;
  if (
    threshold !== undefined &&
    (typeof threshold !== 'number' ||
      !Number.isInteger(threshold) ||
      threshold < 0 ||
      threshold > 100)
  ) {
    throw new Error(
      'system-prompt-leak guardrail similarityThreshold must be an integer between 0 and 100',
    );
  }
}

export function thresholdOf(config: Record<string, unknown> | undefined): number {
  const value = config?.similarityThreshold;
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100
    ? value
    : DEFAULT_LEAKAGE_THRESHOLD;
}
