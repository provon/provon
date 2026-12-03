/**
 * Internal operator route for queue exhaustion replay.
 *
 * This lives in the Cloudflare service (not a neutral package) and requires the
 * shared worker `PROVON_AUTH_SECRET` on every request. Preview mode (default) lists
 * and validates manifests without sending; `apply: true` only enqueues records
 * that pass hash/shape/poison checks through the real producer bindings. There
 * is no automatic replay or scheduled cron; an operator explicitly invokes it.
 */
import type { IngestJob } from '@provon/observability/ingest/queue';
import type { GatewayTelemetryQueueMessage } from '@provon/gateway/telemetry/queue';
import { resolveR2BlobStore } from '../../platform/r2/blob-store.js';
import { CloudflareQueueExhaustionManifestStore } from './manifest-store.js';
import {
  planReplay,
  runReplay,
  type ExhaustionReplayBlobReader,
  type ExhaustionReplayQueueSink,
  type ExhaustionReplayRecord,
  type ExhaustionReplayRecordStore,
  type ExhaustionRole,
  type ReplayManifestEntry,
} from './replay-core.js';

export const QUEUE_EXHAUSTION_REPLAY_PATH = '/internal/queue-exhaustion/replay';

interface ReplayRouteEnv {
  readonly PROVON_AUTH_SECRET?: string;
  readonly PROVON_BLOB_BUCKET?: R2Bucket;
  readonly PROVON_INGEST_QUEUE?: Pick<Queue<IngestJob>, 'send'>;
  readonly PROVON_GATEWAY_TELEMETRY_QUEUE?: Pick<Queue<GatewayTelemetryQueueMessage>, 'send'>;
  readonly PROVON_TELEMETRY_SUMMARY_QUEUE?: Pick<
    Queue<{
      kind: 'telemetry.summary_materialization';
      projectId: string;
      traceIds: readonly string[];
      eventDate?: string;
      createdAtMs: number;
    }>,
    'send'
  >;
}

interface ReplayRouteBody {
  readonly apply?: boolean;
  readonly force?: boolean;
  readonly role?: ExhaustionRole;
  readonly messageId?: string;
}

export async function handleQueueExhaustionReplayRequest(
  request: Request,
  env: ReplayRouteEnv,
): Promise<Response> {
  if (request.method !== 'POST') {
    return Response.json({ error: 'method not allowed; use POST' }, { status: 405 });
  }
  if (!(await authorized(request, env))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  const blobStore = resolveR2BlobStore(env);
  if (!blobStore) {
    return Response.json({ error: 'missing PROVON_BLOB_BUCKET manifest store' }, { status: 503 });
  }
  const manifestStore = new CloudflareQueueExhaustionManifestStore(blobStore);

  let body: ReplayRouteBody = {};
  try {
    body = (await request.json()) as ReplayRouteBody;
  } catch {
    return Response.json({ error: 'invalid JSON body' }, { status: 400 });
  }

  const recordStore = buildRecordStore(manifestStore);
  const blobReader = buildBlobReader(blobStore);
  const sink = buildQueueSink(env);
  const options = {
    apply: Boolean(body.apply),
    force: Boolean(body.force),
    ...(body.role ? { role: body.role } : {}),
    ...(body.messageId ? { messageId: body.messageId } : {}),
  };

  try {
    if (!options.apply) {
      const entries = await recordStore.list();
      const plans = await planReplay(entries, blobReader, options);
      return Response.json({
        mode: 'preview',
        planned: plans.length,
        entries: plans.map((plan) => ({
          manifestKey: plan.entry.manifestKey,
          role: plan.entry.record.role,
          messageId: plan.entry.record.messageId,
          decision: plan.decision,
        })),
      });
    }
    const summary = await runReplay(recordStore, blobReader, sink, options);
    return Response.json({
      mode: 'apply',
      applied: summary.applied,
      planned: summary.planned,
      sent: summary.sent,
      skippedPoison: summary.skippedPoison,
      invalid: summary.invalid,
      stateUpdateFailures: summary.stateUpdateFailures,
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}

async function authorized(request: Request, env: ReplayRouteEnv): Promise<boolean> {
  const expected = env.PROVON_AUTH_SECRET?.trim();
  if (!expected) return false;
  const presented =
    request.headers
      .get('Authorization')
      ?.replace(/^Bearer\s+/i, '')
      .trim() ?? request.headers.get('X-Internal-Secret')?.trim();
  if (!presented) return false;
  return constantTimeEqual(expected, presented);
}

async function constantTimeEqual(expected: string, actual: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const expectedDigest = await crypto.subtle.digest('SHA-256', encoder.encode(expected));
  const actualDigest = await crypto.subtle.digest('SHA-256', encoder.encode(actual));
  const a = new Uint8Array(expectedDigest);
  const b = new Uint8Array(actualDigest);
  if (a.length !== b.length) return false;
  let mismatch = 0;
  for (let index = 0; index < a.length; index += 1) {
    mismatch |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return mismatch === 0;
}

function buildRecordStore(
  store: CloudflareQueueExhaustionManifestStore,
): ExhaustionReplayRecordStore {
  return {
    async list(): Promise<ReplayManifestEntry[]> {
      const keys = await store.listManifestKeys();
      const entries: ReplayManifestEntry[] = [];
      for (const key of keys) {
        const record = await store.readManifest(key);
        if (record)
          entries.push({ manifestKey: key, record: record as unknown as ExhaustionReplayRecord });
      }
      return entries;
    },
    async update(_manifestKey, record) {
      await store.writeManifest(record as unknown as Parameters<typeof store.writeManifest>[0]);
    },
  };
}

function buildBlobReader(
  blobStore: NonNullable<ReturnType<typeof resolveR2BlobStore>>,
): ExhaustionReplayBlobReader {
  return {
    async read(blobKey) {
      const body = await blobStore.get(blobKey);
      if (body === null) return null;
      return typeof body === 'string' ? new TextEncoder().encode(body) : body;
    },
  };
}

function buildQueueSink(env: ReplayRouteEnv): ExhaustionReplayQueueSink {
  return {
    async sendIngest(job) {
      if (!env.PROVON_INGEST_QUEUE) throw new Error('missing PROVON_INGEST_QUEUE producer binding');
      await env.PROVON_INGEST_QUEUE.send(job);
    },
    async sendGateway(message) {
      if (!env.PROVON_GATEWAY_TELEMETRY_QUEUE) {
        throw new Error('missing PROVON_GATEWAY_TELEMETRY_QUEUE producer binding');
      }
      await env.PROVON_GATEWAY_TELEMETRY_QUEUE.send(message);
    },
    async sendSummary(message) {
      if (!env.PROVON_TELEMETRY_SUMMARY_QUEUE) {
        throw new Error('missing PROVON_TELEMETRY_SUMMARY_QUEUE producer binding');
      }
      await env.PROVON_TELEMETRY_SUMMARY_QUEUE.send(message);
    },
  };
}
