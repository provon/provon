/**
 * Single source of truth for Diagnostics protocol/policy version tags.
 *
 * These strings are persisted alongside analysis results, review bundles, and
 * Model review payloads, so they must be changed deliberately and never derived
 * from package versions.
 */

/** Stamped on every conversation diagnosis result (`policyVersion`). */
export const CONVERSATION_DIAGNOSIS_POLICY_VERSION = 'cdp-v5';

/** Stamped on each deterministic review bundle.
 * v4 makes fact ids opaque and resolves facts through stable source event ids. */
export const REVIEW_BUNDLE_POLICY_VERSION = 'review-v4';

/** Version of the model review request/response JSON schema.
 * v6 exposes each rule hint's allowed fact ids and routes cross-scope proof to
 * global discovery without depending on an unconfirmed rule parent.
 * v5 makes fact ids opaque and prevents cached index-encoded citations from being reused.
 * v4 added task criteria, per-criterion assessments, criterion-linked findings,
 * and explicit contradiction/omission proof modes. Cached earlier reviews are
 * not reused because the cache key carries this version. */
export const REVIEW_REQUEST_SCHEMA_VERSION = 'provon-review-v6';
