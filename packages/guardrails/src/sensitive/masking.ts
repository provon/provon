/**
 * Partial-character masking (the industry `mask` operator): the value is made
 * unreadable while keeping a minimal, human-recognisable tail.
 *
 * Masking is deterministic (the same value always yields the same mask), needs
 * no key, and is irreversible — there is deliberately no unmask path. The
 * visible policy per category is owned by the detector registry; this module
 * is a thin lookup so redaction stays a single call site.
 *
 * Every mask output contains `*`, which none of the sensitive-content
 * detectors accepts inside a value, so a masked model output can never be
 * re-detected as a fresh leak on the next scan.
 */

import { detectorForCategory, SECRET_MASK } from './detectors.js';

export function maskSensitiveValue(category: string, value: string): string {
  return detectorForCategory(category)?.mask(value) ?? SECRET_MASK;
}
