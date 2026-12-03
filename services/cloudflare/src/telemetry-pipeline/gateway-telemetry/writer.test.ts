import { jsonBlobBody } from '@provon/observability/blob-body';
import {
  createGatewayTelemetryJobId,
  createGatewayTelemetryWorkerId,
  fingerprintGatewayTelemetryStagedPayload,
} from '@provon/gateway/telemetry/queue-ids';
import { hashGatewayAttemptSpanId } from '@provon/gateway/attempt/attempt-ids';
import {
  createGatewayProviderCredentialId,
  createGatewayProviderKeyId,
  hashGatewayCredentialFingerprint,
} from '@provon/gateway/providers/key-ids';
import {
  createGatewayUsagePolicyId,
  createGatewayUsageReservationId,
  hashGatewayUsageEventId,
} from '@provon/gateway/usage/usage-ids';
import {
  createGatewayRequestId,
  hashGatewayTraceRootSpanId,
} from '@provon/gateway/request/request-ids';
import {
  createGatewayAnthropicToolUseId,
  createGatewayChatCompletionId,
  createGatewayFunctionCallItemId,
  createGatewayResponseMessageItemId,
  createGatewayResponsesId,
  createGatewayToolCallId,
} from '@provon/gateway/openai-api/object-ids';
import { normalizeTelemetrySpan } from '@provon/observability/telemetry-normalizer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GatewayTelemetryQueueMessage } from '@provon/gateway/telemetry/queue';

/** Fixed 48-bit millisecond timestamp used for deterministic golden vectors. */
const FIXED_NOW_MS = 1767225600000;
/** All-zero 16-byte random section. */
const ZERO_RANDOM_SEED = Array.from({ length: 16 }, () => 0);
/** Deterministic mixed 16-byte random section; version/variant bytes are overridden by uuid. */
const MIXED_RANDOM_SEED = [
  0xa5, 0x7c, 0x1f, 0xe3, 0x09, 0x6b, 0x4d, 0x2e, 0x91, 0xb8, 0x37, 0xc0, 0x5a, 0xf2, 0x84, 0x1d,
];

/** Build deterministic uuid v7 options from a fixed timestamp and random seed. */
function deterministicOptions(seed: number[]) {
  return { msecs: FIXED_NOW_MS, random: Uint8Array.from(seed) };
}

const mocks = vi.hoisted(() => ({
  getTelemetryPipelineRuntime: vi.fn(),
  objects: new Map<string, string>(),
  blobStore: {
    put: vi.fn(async ({ key, body }: { key: string; body: string }) => {
      mocks.objects.set(key, body);
      return {
        key,
        sizeBytes: new TextEncoder().encode(body).byteLength,
        contentHash: fingerprintGatewayTelemetryStagedPayload(body),
      };
    }),
    get: vi.fn(async (key: string) => mocks.objects.get(key) ?? null),
    delete: vi.fn(async (key: string) => {
      mocks.objects.delete(key);
    }),
  },
}));

vi.mock('../composition.js', () => ({
  getTelemetryPipelineRuntime: mocks.getTelemetryPipelineRuntime,
}));
vi.mock('../../platform/r2/blob-store.js', () => ({
  resolveR2BlobStore: () => mocks.blobStore,
}));

import { writeGatewayTelemetryFromQueue } from './writer.js';

const TEST_ORGANIZATION_ID = 'orgtest';
const TEST_PROJECT_ID = 'protest';

describe('writeGatewayTelemetryFromQueue', () => {
  beforeEach(() => {
    mocks.getTelemetryPipelineRuntime.mockReset();
    mocks.objects.clear();
  });

  it('writes staged spans, records stable provenance, then deletes the staging blob', async () => {
    const appendSpans = vi.fn(async () => undefined);
    const requestTraceSummaryMaterialization = vi.fn(async () => undefined);
    mocks.getTelemetryPipelineRuntime.mockResolvedValue({
      telemetryMetering: { recordSpans: vi.fn(async () => undefined) },
      stores: { traceStore: { appendSpans } },
      traceSummaryMaterializationQueue: { requestTraceSummaryMaterialization },
    });
    const message = await stageMessage();

    await writeGatewayTelemetryFromQueue({} as never, message);

    const spanWrites = appendSpans.mock.calls[0]?.[1] ?? [];
    expect(appendSpans).toHaveBeenCalledWith(TEST_PROJECT_ID, spanWrites, {
      sources: [
        {
          jobId: 'gateway:req_rpc',
          idempotencyKey: `gateway-trace:v2:${TEST_ORGANIZATION_ID}:${TEST_PROJECT_ID}:req_rpc:1721088000000:1721088000010`,
          firstRecordIndex: 0,
          recordCount: 1,
        },
      ],
    });
    expect(requestTraceSummaryMaterialization).toHaveBeenCalledWith(TEST_PROJECT_ID, [
      { traceId: 'req_rpc', eventDate: '2024-07-16' },
    ]);
    expect(await mocks.blobStore.get(message.staging.blobKey)).toBeNull();
  });

  it.each(['gateway', 'internal'] as const)(
    'unified post-save entry classifies the trusted queue origin, origin=%s',
    async (origin) => {
      const appendSpans = vi.fn(async () => undefined);
      const recordSpans = vi.fn(async () => undefined);
      mocks.getTelemetryPipelineRuntime.mockResolvedValue({
        stores: { traceStore: { appendSpans } },
        telemetryMetering: { recordSpans },
      });
      const message = await stageMessage();
      message.origin = origin;
      await writeGatewayTelemetryFromQueue({} as never, message);
      expect(appendSpans).toHaveBeenCalledOnce();
      // The commit tail always reaches the unified recorder; the trusted
      // message.origin decides the producer, never the span kind or attributes.
      expect(recordSpans).toHaveBeenCalledTimes(1);
      expect(recordSpans).toHaveBeenCalledWith(
        expect.objectContaining({
          producer: origin === 'gateway' ? 'gateway_capture' : 'platform_internal',
        }),
      );
    },
  );

  it('retains staging when the injected recorder rejects, so a redelivery can finish without dropping the batch', async () => {
    mocks.getTelemetryPipelineRuntime.mockResolvedValue({
      stores: { traceStore: { appendSpans: vi.fn(async () => undefined) } },
      telemetryMetering: {
        recordSpans: vi.fn(async () => {
          throw new Error('metering unavailable');
        }),
      },
    });
    const message = await stageMessage();
    await expect(writeGatewayTelemetryFromQueue({} as never, message)).rejects.toThrow(
      'metering unavailable',
    );
    expect(await mocks.blobStore.get(message.staging.blobKey)).not.toBeNull();
  });

  it('retains the staging blob when persistence fails', async () => {
    mocks.getTelemetryPipelineRuntime.mockResolvedValue({
      stores: {
        traceStore: { appendSpans: vi.fn(async () => Promise.reject(new Error('unavailable'))) },
      },
    });
    const message = await stageMessage();

    await expect(writeGatewayTelemetryFromQueue({} as never, message)).rejects.toThrow(
      'unavailable',
    );
    expect(await mocks.blobStore.get(message.staging.blobKey)).not.toBeNull();
  });
});

// Workers-isolate live probe: the fixed derived vectors and generated-id shapes of every
// gateway identity module must match the adjacent Node tests
// (packages/gateway/src/**/*-ids.test.ts) inside workerd.
describe('gateway identity vectors inside the Workers isolate', () => {
  it('reproduces the production derived digests for the fixed vectors inside workerd', () => {
    expect(hashGatewayTraceRootSpanId('trace-001')).toBe('gwrt1jvov3kprkapq');
    expect(
      hashGatewayAttemptSpanId({
        requestSpanId: 'span-parent-1',
        index: 0,
        provider: 'openai',
      }),
    ).toBe('gwat1b5q810wexky0');
    expect(hashGatewayCredentialFingerprint('cred-01HZ9ABC')).toBe('gwcr3fkndbt7m7q3y');
    expect(hashGatewayUsageEventId('violation', 'req-1', 'pol-1')).toBe('gwue3fbqnsycl86n5');
  });

  it('mixes multi-byte input through the same digest inside workerd', () => {
    expect(hashGatewayTraceRootSpanId('trace-测试😀')).toBe('gwrt3rfivmte0sbts');
    expect(hashGatewayCredentialFingerprint('cred-测试😀')).toBe('gwcr21lkhvhongpsr');
    expect(hashGatewayUsageEventId('violation', 'req-测试😀', 'pol-1')).toBe('gwue13hat9y1n7m4v');
  });

  it('mixes kana, Hangul, Arabic and accented-Latin input through the same digest inside workerd', () => {
    expect(hashGatewayTraceRootSpanId('trace-セッション')).toBe('gwrt1hgq2amp1wy78');
    expect(hashGatewayTraceRootSpanId('trace-대화-로그')).toBe('gwrt1uo3xkbntzehm');
    expect(hashGatewayTraceRootSpanId('trace-مرجع')).toBe('gwrt0hbjwpucs3m14');
    expect(hashGatewayTraceRootSpanId('trace-cafétéria')).toBe('gwrt16vupw7uxdd9z');
    expect(hashGatewayCredentialFingerprint('cred-ネットワーク')).toBe('gwcr2rbijjccittka');
    expect(hashGatewayCredentialFingerprint('cred-자격증')).toBe('gwcr1mb5bskd9amn6');
    expect(hashGatewayCredentialFingerprint('cred-بيانات-اعتماد')).toBe('gwcr26ojfud77wxqi');
    expect(hashGatewayCredentialFingerprint('cred-café-ñandú')).toBe('gwcr3jmmicijvg1fw');
    expect(hashGatewayUsageEventId('violation', 'req-日本語', 'pol-1')).toBe('gwue29ttsr5m4b5lb');
    expect(hashGatewayUsageEventId('violation', 'req-セッション', 'pol-1')).toBe(
      'gwue3co6th89s4iif',
    );
    expect(hashGatewayUsageEventId('violation', 'req-대화', 'pol-1')).toBe('gwue16vbeo9berfna');
    expect(hashGatewayUsageEventId('violation', 'req-مرجع', 'pol-1')).toBe('gwue0191ezc76lx4z');
    expect(hashGatewayUsageEventId('violation', 'req-cafétéria', 'pol-1')).toBe(
      'gwue124tf62shjry0',
    );
  });

  it('generated ids keep fixed four-letter business prefixes with a v7 hex body inside workerd', () => {
    const requestId = createGatewayRequestId();
    expect(requestId.startsWith('gwrq')).toBe(true);
    expect(requestId.slice(4)).toMatch(/^[0-9a-f]{32}$/);
    expect(createGatewayProviderKeyId().startsWith('gwky')).toBe(true);
    expect(createGatewayProviderCredentialId().startsWith('gwcr')).toBe(true);
    expect(createGatewayUsageReservationId().startsWith('gwrs')).toBe(true);
    expect(createGatewayUsagePolicyId().startsWith('gwpl')).toBe(true);
    expect(createGatewayTelemetryJobId().startsWith('gwtj')).toBe(true);
    expect(createGatewayTelemetryWorkerId().startsWith('gwtw')).toBe(true);
  });

  it('keeps protocol-object prefixes consistent inside workerd', () => {
    expect(createGatewayResponsesId().startsWith('gwrp')).toBe(true);
    expect(createGatewayResponseMessageItemId().startsWith('gwms')).toBe(true);
    expect(createGatewayToolCallId().startsWith('gwtc')).toBe(true);
    expect(createGatewayFunctionCallItemId().startsWith('gwfc')).toBe(true);
    expect(createGatewayChatCompletionId().startsWith('gwcc')).toBe(true);
    expect(createGatewayAnthropicToolUseId().startsWith('gwtu')).toBe(true);
  });

  it('reproduces the fixed dual-FNV staged-payload digests inside workerd', () => {
    expect(fingerprintGatewayTelemetryStagedPayload('')).toBe('811c9dc501000193');
    expect(fingerprintGatewayTelemetryStagedPayload('provon')).toBe('ef632ea3b705be59');
    expect(fingerprintGatewayTelemetryStagedPayload('blob payload')).toBe('5b964514e1a34946');
    expect(fingerprintGatewayTelemetryStagedPayload('测试😀 payload')).toBe('b99ebea0bfddc174');
    expect(fingerprintGatewayTelemetryStagedPayload('テスト ペイロード 🚀')).toBe(
      '242203110a5b705f',
    );
    expect(fingerprintGatewayTelemetryStagedPayload('테스트 페이로드')).toBe('9cb5ce166f6aa8fa');
    expect(fingerprintGatewayTelemetryStagedPayload('حمولة الاختبار')).toBe('45f3a9ce6041fa08');
    expect(fingerprintGatewayTelemetryStagedPayload('cafétéria naïve señor')).toBe(
      '908c2a6eca35b1d0',
    );
    expect(fingerprintGatewayTelemetryStagedPayload(new TextEncoder().encode('blob payload'))).toBe(
      '5b964514e1a34946',
    );
  });

  it('reproduces fixed-timestamp zero/mixed byte bodies for generated ids inside workerd', () => {
    const zero = deterministicOptions(ZERO_RANDOM_SEED);
    expect(createGatewayRequestId(zero)).toBe('gwrq019b76daa80070008000000000000000');
    expect(createGatewayProviderKeyId(zero)).toBe('gwky019b76daa80070008000000000000000');
    expect(createGatewayUsagePolicyId(zero)).toBe('gwpl019b76daa80070008000000000000000');
    expect(createGatewayTelemetryJobId(zero)).toBe('gwtj019b76daa80070008000000000000000');
    expect(createGatewayResponsesId(zero)).toBe('gwrp019b76daa80070008000000000000000');

    expect(createGatewayTelemetryWorkerId(deterministicOptions(MIXED_RANDOM_SEED))).toBe(
      'gwtw019b76daa80074d2ba46e3c05af2841d',
    );
  });
});

async function stageMessage(): Promise<GatewayTelemetryQueueMessage> {
  const body = jsonBlobBody({
    schemaVersion: 1,
    spans: [
      normalizeTelemetrySpan({
        user_id: null,
        conversation_id: null,
        trace_id: 'req_rpc',
        span_id: 'req_rpc',
        parent_span_id: null,
        name: 'POST /v1/chat/completions',
        kind: 'SERVER',
        start_ms: 1_721_088_000_000,
        end_ms: 1_721_088_000_010,
        status: 'OK',
        attributes: {},
        events: [],
      }),
    ],
  });
  const staged = await mocks.blobStore.put({
    key: `gateway-telemetry-staging/${crypto.randomUUID()}.json`,
    body,
  });
  return {
    kind: 'gateway.telemetry.write',
    schemaVersion: 2,
    origin: 'gateway',
    organizationId: TEST_ORGANIZATION_ID,
    projectId: TEST_PROJECT_ID,
    traceId: 'req_rpc',
    startedAtMs: 1_721_088_000_000,
    endedAtMs: 1_721_088_000_010,
    staging: {
      blobKey: staged.key,
      sizeBytes: staged.sizeBytes,
      payloadContentHash: staged.contentHash,
    },
    createdAtMs: 1_721_088_000_010,
  };
}
