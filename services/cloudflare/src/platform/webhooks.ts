import { DrizzleWebhookStore } from '@provon/meta-store/webhooks/webhook-store';
import { WebhookFindingObserver, WebhookService } from '@provon/api/webhooks/service';
import { resolveWebhookUrlPolicy } from '@provon/api/webhooks/url';
import { createWorkerMetaDb } from './d1/meta-db.js';

export interface WorkerWebhookBindings {
  PROVON_META_DB?: D1Database;
  PROVON_AUTH_SECRET?: string;
  /**
   * Self-hosted / guarded environments may explicitly permit private or
   * plain-HTTP webhook destinations. The Worker deployment defaults to public
   * https-only endpoints (SSRF protection).
   */
  PROVON_WEBHOOK_ALLOW_PRIVATE_URLS?: string;
}

export interface WorkerWebhookRuntime {
  readonly service: WebhookService;
  readonly observer: WebhookFindingObserver;
}

/**
 * Builds the runtime-agnostic webhook service over the Worker's D1 metadata
 * database. Returns undefined when the bindings are absent (narrow test
 * fixtures), so callers can omit the capability instead of failing assembly.
 *
 * The signing secret must be the same PROVON_AUTH_SECRET used by the API
 * Worker that created the endpoints, otherwise delivery cannot unseal them.
 */
export function createWorkerWebhookRuntime(
  env: WorkerWebhookBindings,
): WorkerWebhookRuntime | undefined {
  if (!env.PROVON_META_DB || !env.PROVON_AUTH_SECRET) {
    // In production the worker-config gate rejects a missing PROVON_AUTH_SECRET
    // before composition; this warning covers narrow test fixtures and any
    // future assembly path that reaches here without the bindings.
    console.warn(
      '[webhooks] PROVON_META_DB or PROVON_AUTH_SECRET binding is missing; Finding webhooks are disabled.',
    );
    return undefined;
  }
  const metaDb = createWorkerMetaDb({ PROVON_META_DB: env.PROVON_META_DB });
  // Reuse the exact policy resolver the API Worker uses at admission time so
  // delivery-time re-validation can never diverge from endpoint creation.
  // Workers have no DNS resolver port; the edge egress boundary is the
  // second layer of the SSRF control.
  const service = new WebhookService({
    store: new DrizzleWebhookStore(metaDb),
    secretKey: env.PROVON_AUTH_SECRET,
    urlPolicy: resolveWebhookUrlPolicy({
      allowPrivateSetting: env.PROVON_WEBHOOK_ALLOW_PRIVATE_URLS,
      deploymentTarget: 'worker',
    }),
  });
  return { service, observer: new WebhookFindingObserver(service) };
}
