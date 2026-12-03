import { isRecord } from './json.js';
import type { GuardrailConfig, GuardrailMode } from './types.js';
export function normalizeGuardrailConfig(value: unknown): GuardrailConfig {
  const record = isRecord(value) ? value : {};
  const mode: GuardrailMode =
    record.mode === 'off' || record.mode === 'audit' || record.mode === 'enforce'
      ? record.mode
      : 'enforce';
  const parallelChecks =
    typeof record.parallelChecks === 'boolean' ? record.parallelChecks : undefined;
  return {
    mode,
    ...(parallelChecks === undefined ? {} : { parallelChecks }),
  };
}
