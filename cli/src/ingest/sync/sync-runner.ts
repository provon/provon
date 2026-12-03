import { projectAgentTranscriptToSpans } from '../../transcripts/otel-projection.js';
import type { AgentTranscriptSource } from '../../transcripts/transcript.js';
import {
  applyTranscriptToolOutputMode,
  sanitizationForTranscriptToolOutputMode,
} from '../../transcripts/tool-output.js';
import { detectAgentTranscriptFormat, parseAgentTranscript } from '../../transcripts/parser.js';
import { discoverAgentTranscriptFiles, readTranscriptFileText } from '../../transcripts/files.js';
import {
  encodeOtlpTraceExport,
  type OtlpTraceExportRequest,
} from '@provon/observability/otlp/encode';
import type { CliApiClient } from '../../api-client.js';
import { errorMessage } from '../../cli-errors.js';
import { sha256Hex, type SyncStateStore } from './state-store.js';
import { uploadOtlpExport } from '../otlp-upload.js';
import type { ToolOutputMode, OTelResourceAttributes } from '../transcript-projection.js';

export type { ToolOutputMode, OTelResourceAttributes } from '../transcript-projection.js';

export interface RunSyncOnceInput {
  rootPath: string;
  client: CliApiClient;
  stateStore: SyncStateStore;
  dryRun?: boolean;
  printSample?: boolean;
  includeToolOutput?: ToolOutputMode;
  maxPayloadBytes?: number;
  resourceAttributes?: OTelResourceAttributes;
  now?: () => number;
}

export interface SyncedTranscriptSummary {
  file: string;
  source: AgentTranscriptSource;
  traceId: string;
  conversationId: string;
  eventCount: number;
  payloads: number;
  bytes: number;
  jobIds: string[];
  warnings: string[];
}

export interface SyncFailureSummary {
  file: string;
  message: string;
}

export interface SyncOnceResult {
  rootPath: string;
  source: AgentTranscriptSource | 'mixed' | 'unknown';
  sources: AgentTranscriptSource[];
  statePath: string;
  dryRun: boolean;
  scannedFiles: number;
  changedFiles: number;
  skippedFiles: number;
  uploadedFiles: number;
  uploadedPayloads: number;
  uploadedBytes: number;
  syncedTranscripts: SyncedTranscriptSummary[];
  failures: SyncFailureSummary[];
  sample?: OtlpTraceExportRequest;
}

const SYNC_FORMAT_VERSION = 'provon-agent-transcript-sync-v3';

export async function runSyncOnce(input: RunSyncOnceInput): Promise<SyncOnceResult> {
  const now = input.now ?? (() => Date.now());
  const files = await discoverAgentTranscriptFiles(input.rootPath);
  const state = await input.stateStore.read();
  const syncedTranscripts: SyncedTranscriptSummary[] = [];
  const failures: SyncFailureSummary[] = [];
  let changedFiles = 0;
  let skippedFiles = 0;
  let uploadedPayloads = 0;
  let uploadedBytes = 0;
  let sample: OtlpTraceExportRequest | undefined;
  const detectedSources = new Set<AgentTranscriptSource>();

  for (const file of files) {
    try {
      const text = await readTranscriptFileText(file, { nowMs: now() });
      const detection = detectAgentTranscriptFormat({ text, filePath: file.path });
      detectedSources.add(detection.source);
      const contentHash = sha256Hex(
        `${SYNC_FORMAT_VERSION}:${detection.source}:${detection.format}:${input.includeToolOutput ?? 'truncated'}:${text}`,
      );
      if (state.files[file.path]?.contentHash === contentHash) {
        skippedFiles += 1;
        continue;
      }

      changedFiles += 1;
      const transcript = applyTranscriptToolOutputMode(
        parseAgentTranscript({
          text,
          filePath: file.path,
          sanitization: sanitizationForTranscriptToolOutputMode(
            input.includeToolOutput ?? 'truncated',
          ),
        }),
        input.includeToolOutput ?? 'truncated',
      );
      if (transcript.events.length === 0) {
        if (!input.dryRun) {
          state.files[file.path] = {
            path: file.path,
            contentHash,
            size: file.size,
            mtimeMs: file.mtimeMs,
            uploadedAtMs: now(),
            eventCount: 0,
            traceId: null,
          };
        }
        continue;
      }

      const spans = projectAgentTranscriptToSpans(transcript, {
        ...(input.resourceAttributes ? { resourceAttributes: input.resourceAttributes } : {}),
      });
      const payload = encodeOtlpTraceExport(spans);
      if (input.printSample && !sample) sample = sampleOtlpExport(payload);
      const upload = input.dryRun
        ? { payloads: 0, bytes: Buffer.byteLength(JSON.stringify(payload), 'utf8'), jobIds: [] }
        : await uploadOtlpExport(input.client, payload, {
            ...(input.maxPayloadBytes ? { maxPayloadBytes: input.maxPayloadBytes } : {}),
          });

      uploadedPayloads += upload.payloads;
      uploadedBytes += upload.bytes;
      syncedTranscripts.push({
        file: file.path,
        source: transcript.source,
        traceId: transcript.traceId,
        conversationId: transcript.conversationId,
        eventCount: transcript.events.length,
        payloads: upload.payloads,
        bytes: upload.bytes,
        jobIds: upload.jobIds,
        warnings: transcript.warnings,
      });

      if (!input.dryRun) {
        state.files[file.path] = {
          path: file.path,
          contentHash,
          size: file.size,
          mtimeMs: file.mtimeMs,
          uploadedAtMs: now(),
          eventCount: transcript.events.length,
          traceId: transcript.traceId,
        };
      }
    } catch (error) {
      failures.push({ file: file.path, message: errorMessage(error) });
    }
  }

  if (!input.dryRun) await input.stateStore.write(state);

  return {
    rootPath: input.rootPath,
    source: aggregateSource(detectedSources),
    sources: [...detectedSources].sort(),
    statePath: input.stateStore.path,
    dryRun: input.dryRun === true,
    scannedFiles: files.length,
    changedFiles,
    skippedFiles,
    uploadedFiles: syncedTranscripts.length,
    uploadedPayloads,
    uploadedBytes,
    syncedTranscripts,
    failures,
    ...(sample ? { sample } : {}),
  };
}

function sampleOtlpExport(payload: OtlpTraceExportRequest): OtlpTraceExportRequest {
  const resource = payload.resourceSpans[0];
  const scope = resource?.scopeSpans[0];
  if (!resource || !scope) return payload;
  return {
    resourceSpans: [
      {
        resource: resource.resource,
        scopeSpans: [
          {
            scope: scope.scope,
            spans: scope.spans.slice(0, 5),
          },
        ],
      },
    ],
  };
}

function aggregateSource(
  sources: ReadonlySet<AgentTranscriptSource>,
): AgentTranscriptSource | 'mixed' | 'unknown' {
  if (sources.size === 0) return 'unknown';
  if (sources.size === 1) return [...sources][0] ?? 'unknown';
  return 'mixed';
}
