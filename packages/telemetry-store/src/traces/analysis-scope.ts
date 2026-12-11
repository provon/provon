/**
 * Scope stamped on diagnostic analysis run spans. These spans are derived
 * execution history attached to a source trace, so they must not decide the
 * source conversation's status or failure counts.
 */
export const DIAGNOSTIC_ANALYSIS_SCOPE = 'provon.diagnostics';
