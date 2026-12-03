import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { setDefaultResultOrder } from 'node:dns';
import { fileURLToPath } from 'node:url';

import { encodeOtlpTraceExport } from '@provon/observability/otlp/encode';
import type { OTelSpan } from '@provon/telemetry-schema';

import { assertDemoReleaseTarget, type DemoReleaseTarget } from './release-target.js';
import { TEST_API_SECRET } from './seed-data.js';
import { buildDemoReports } from './telemetry.js';

/**
 * Demo OTLP trace projection.
 *
 * The online target reuses the same deterministic report generator as the local
 * seed instead of keeping a second trace inventory. Findings are anchored to
 * committed warehouse traces by `seedFindings()`; this module only stages the
 * trace evidence through the guarded demo OTLP endpoint.
 */

export interface DemoTelemetryPlan {
  reports: number;
  traces: number;
  spans: number;
  payloads: number;
  estimatedBytes: number;
  fixtureFingerprint: string;
  traceIdSample: string[];
  findings: {
    status: 'pending-readback';
    reason: 'Findings are generated only after warehouse readback confirms committed traces.';
  };
}

export interface DemoTelemetryUploadResult {
  mode: 'applied';
  endpoint: string;
  plan: DemoTelemetryPlan;
  selectedTraces: number;
  uploaded: Array<{
    traceId: string;
    status: number;
    queued: boolean;
    jobId?: string;
    bytes: number;
  }>;
  skipped: string[];
  fixtureFingerprint: string;
  jobs: Array<{
    traceIds: string[];
    status: number;
    queued: boolean;
    jobId?: string;
    bytes: number;
  }>;
  secretRedacted: true;
}

interface UploadManifestRecord {
  status: number;
  queued: boolean;
  jobId?: string;
  bytes: number;
  recordedAt: string;
}

interface UploadManifest {
  profile: 'demo';
  fixtureFingerprint?: string;
  uploaded: Record<string, UploadManifestRecord>;
}

interface BuiltDemoTelemetry {
  reports: number;
  spans: number;
  traceIds: string[];
  payloads: Array<{ traceIds: string[]; body: string; bytes: number }>;
  spansByTrace: Map<string, OTelSpan[]>;
  fixtureFingerprint: string;
}

const FIXTURE_FINGERPRINT_VERSION = 'demo-telemetry-fixture-v1';
const TRACE_BATCH_MAX_TRACES = 40;
const TRACE_BATCH_MAX_BYTES = 3 * 1024 * 1024;

function canonicalFixtureSpan(span: OTelSpan) {
  return {
    span_id: span.span_id,
    parent_span_id: span.parent_span_id,
    name: span.name,
    kind: span.kind,
    status: span.status,
    conversation_id: span.conversation_id,
    user_id: span.user_id,
    scope_name: span.scope_name,
    service_name: span.attributes['service.name'] ?? null,
    scenario: span.attributes['provon.seed.scenario'] ?? null,
    event_names: span.events.map((event) => event.name),
    gen_ai: {
      span_type: span.gen_ai?.span_type ?? null,
      operation_name: span.gen_ai?.operation_name ?? null,
      provider_name: span.gen_ai?.provider_name ?? null,
      request_model: span.gen_ai?.request?.model ?? null,
      response_model: span.gen_ai?.response?.model ?? null,
      tool_name: span.gen_ai?.tool?.name ?? null,
      workflow_name: span.gen_ai?.workflow?.name ?? null,
      agent_name: span.gen_ai?.agent?.name ?? null,
    },
  };
}

function stableFixtureFingerprint(spansByTrace: Map<string, OTelSpan[]>): string {
  const canonical = [...spansByTrace.entries()]
    .sort(([leftTraceId], [rightTraceId]) => leftTraceId.localeCompare(rightTraceId))
    .map(([traceId, spans]) => ({
      trace_id: traceId,
      span_count: spans.length,
      spans: spans
        .map(canonicalFixtureSpan)
        .sort((left, right) => left.span_id.localeCompare(right.span_id)),
    }));
  const payload = JSON.stringify({ version: FIXTURE_FINGERPRINT_VERSION, traces: canonical });
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

function buildDemoTelemetry(
  referenceNowMs = Date.now(),
  options: { limit?: number; includeTraceIds?: readonly string[] } = {},
): BuiltDemoTelemetry {
  const reports = buildDemoReports(referenceNowMs);
  const spansByTrace = new Map<string, OTelSpan[]>();
  for (const report of reports) {
    for (const span of report.spans) {
      const bucket = spansByTrace.get(span.trace_id) ?? [];
      bucket.push(span);
      spansByTrace.set(span.trace_id, bucket);
    }
  }

  const allowed = options.includeTraceIds ? new Set(options.includeTraceIds) : null;
  const sortedTraceIds = [...spansByTrace.keys()]
    .filter((traceId) => !allowed || allowed.has(traceId))
    .sort();
  const traceIds =
    typeof options.limit === 'number' ? sortedTraceIds.slice(0, options.limit) : sortedTraceIds;
  const payloads = buildTracePayloadBatches(traceIds, spansByTrace);

  return {
    reports: reports.length,
    spans: reports.reduce((total, report) => total + report.spans.length, 0),
    traceIds,
    payloads,
    spansByTrace,
    fixtureFingerprint: stableFixtureFingerprint(spansByTrace),
  };
}

function buildTracePayloadBatches(
  traceIds: readonly string[],
  spansByTrace: Map<string, OTelSpan[]>,
): Array<{ traceIds: string[]; body: string; bytes: number }> {
  const payloads: Array<{ traceIds: string[]; body: string; bytes: number }> = [];
  const pushBatch = (batchTraceIds: string[]): void => {
    const spans = batchTraceIds.flatMap((traceId) => spansByTrace.get(traceId) ?? []);
    const body = JSON.stringify(encodeOtlpTraceExport(spans));
    const bytes = Buffer.byteLength(body, 'utf8');
    if (bytes > TRACE_BATCH_MAX_BYTES && batchTraceIds.length > 1) {
      const middle = Math.ceil(batchTraceIds.length / 2);
      pushBatch(batchTraceIds.slice(0, middle));
      pushBatch(batchTraceIds.slice(middle));
      return;
    }
    payloads.push({ traceIds: batchTraceIds, body, bytes });
  };

  let pending: string[] = [];
  for (const traceId of traceIds) {
    pending.push(traceId);
    if (pending.length >= TRACE_BATCH_MAX_TRACES) {
      pushBatch(pending);
      pending = [];
    }
  }
  if (pending.length > 0) pushBatch(pending);
  return payloads;
}

export function planDemoTelemetryUpload(referenceNowMs = Date.now()): DemoTelemetryPlan {
  const built = buildDemoTelemetry(referenceNowMs);
  return {
    reports: built.reports,
    traces: built.traceIds.length,
    spans: built.spans,
    payloads: built.payloads.length,
    estimatedBytes: built.payloads.reduce((total, payload) => total + payload.bytes, 0),
    fixtureFingerprint: built.fixtureFingerprint,
    traceIdSample: built.traceIds.slice(0, 12),
    findings: {
      status: 'pending-readback',
      reason: 'Findings are generated only after warehouse readback confirms committed traces.',
    },
  };
}

export async function uploadDemoTelemetry(
  target: DemoReleaseTarget,
  options: {
    apply: boolean;
    preview?: boolean;
    sample?: number;
    allowFixtureDrift?: boolean;
    force?: boolean;
    referenceNowMs?: number;
    traceIds?: readonly string[];
  },
): Promise<DemoTelemetryUploadResult | { mode: 'dry-run'; plan: DemoTelemetryPlan }> {
  assertDemoReleaseTarget(target);
  const referenceNowMs = options.referenceNowMs ?? Date.now();
  const plan = planDemoTelemetryUpload(referenceNowMs);
  if (!options.apply) {
    return { mode: 'dry-run', plan };
  }

  const endpoint = target.origins?.otel?.replace(/\/+$/, '');
  if (!endpoint) throw new Error('Missing Demo OTLP origin in resources.local.json');

  const sample = options.preview ? (options.sample ?? 12) : undefined;
  const built = buildDemoTelemetry(referenceNowMs, {
    ...(sample !== undefined ? { limit: sample } : {}),
    ...(options.traceIds ? { includeTraceIds: options.traceIds } : {}),
  });
  const manifestPath = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../.wrangler/seeds/demo-telemetry-upload-manifest.json',
  );
  const manifest: UploadManifest = fs.existsSync(manifestPath)
    ? (JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as UploadManifest)
    : { profile: 'demo', uploaded: {} };
  if (manifest.profile !== 'demo')
    throw new Error('Demo telemetry manifest belongs to another profile');
  if (
    manifest.fixtureFingerprint &&
    manifest.fixtureFingerprint !== built.fixtureFingerprint &&
    !options.allowFixtureDrift
  ) {
    throw new Error(
      'Demo telemetry fixture fingerprint changed; review the deterministic fixture diff and rerun with --allow-fixture-drift only after review',
    );
  }

  const jobs: DemoTelemetryUploadResult['jobs'] = [];
  const uploaded: DemoTelemetryUploadResult['uploaded'] = [];
  const skipped: string[] = [];
  // Node resolves the demo origin to an unreachable IPv6 record first on some
  // networks, which makes `fetch` time out before it ever reaches IPv4.
  setDefaultResultOrder('ipv4first');
  for (const payload of built.payloads) {
    const priorComplete = payload.traceIds.every((traceId) => {
      const prior = manifest.uploaded[traceId];
      return prior?.queued === true && prior.status === 200;
    });
    if (!options.force && priorComplete) {
      skipped.push(...payload.traceIds);
      continue;
    }
    const response = await fetch(`${endpoint}/v1/traces`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${TEST_API_SECRET}`,
      },
      body: payload.body,
      signal: AbortSignal.timeout(60_000),
    });
    const bodyJson = (await response.json().catch(() => null)) as {
      queued?: boolean;
      jobId?: string;
    } | null;
    const job = {
      traceIds: payload.traceIds,
      status: response.status,
      queued: bodyJson?.queued === true,
      ...(bodyJson?.jobId ? { jobId: bodyJson.jobId } : {}),
      bytes: payload.bytes,
    };
    jobs.push(job);
    if (!response.ok || bodyJson?.queued !== true) {
      throw new Error(
        `Demo OTLP upload failed for ${payload.traceIds.length} trace(s) starting at ${payload.traceIds[0]}: HTTP ${response.status}`,
      );
    }
    const bytesPerTrace = Math.ceil(payload.bytes / payload.traceIds.length);
    uploaded.push(
      ...payload.traceIds.map((traceId) => ({
        traceId,
        status: job.status,
        queued: job.queued,
        ...(job.jobId ? { jobId: job.jobId } : {}),
        bytes: bytesPerTrace,
      })),
    );
    for (const traceId of payload.traceIds) {
      manifest.uploaded[traceId] = {
        status: job.status,
        queued: job.queued,
        ...(job.jobId ? { jobId: job.jobId } : {}),
        bytes: bytesPerTrace,
        recordedAt: new Date().toISOString(),
      };
    }
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  manifest.fixtureFingerprint = built.fixtureFingerprint;
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  return {
    mode: 'applied',
    endpoint,
    plan,
    selectedTraces: built.traceIds.length,
    uploaded,
    skipped,
    fixtureFingerprint: built.fixtureFingerprint,
    jobs,
    secretRedacted: true,
  };
}
