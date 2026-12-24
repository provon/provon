// Transcript → OTel span projection used by both capture paths.
//
// Both sync backfill and hooks runtime read a local transcript file, detect
// its format, parse it, and project it into OTel spans. This module
// wraps that pipeline so the two paths share one implementation.

import { statSync } from 'node:fs';
import { projectAgentTranscriptToSpans } from '../transcripts/otel-projection.js';
import {
  applyTranscriptToolOutputMode,
  sanitizationForTranscriptToolOutputMode,
  type TranscriptToolOutputMode,
} from '../transcripts/tool-output.js';
import { detectAgentTranscriptFormat, parseAgentTranscript } from '../transcripts/parser.js';
import type { AgentTranscriptSource } from '../transcripts/transcript.js';
import {
  encodeOtlpTraceExport,
  type OtlpTraceExportRequest,
} from '@provon/observability/otlp/encode';
import type { OTelSpan } from '@provon/telemetry-schema';

export type ToolOutputMode = TranscriptToolOutputMode;
export type OTelResourceAttributes = Record<string, string | number | boolean>;

export interface ProjectTranscriptOptions {
  filePath?: string;
  includeToolOutput?: ToolOutputMode;
  resourceAttributes?: OTelResourceAttributes;
  sourceOverride?: AgentTranscriptSource;
  fallbackSessionId?: string;
  /** Deterministic base time for transcripts without record timestamps. */
  fallbackTimestampMs?: number;
}

function transcriptFileTimestampMs(filePath: string | undefined): number | undefined {
  if (!filePath) return undefined;
  try {
    const info = statSync(filePath);
    const base = info.birthtimeMs > 0 ? info.birthtimeMs : info.mtimeMs;
    return Number.isFinite(base) && base > 0 ? Math.floor(base) : undefined;
  } catch {
    return undefined;
  }
}

export interface ProjectedTranscript {
  source: AgentTranscriptSource;
  spans: OTelSpan[];
  exportRequest: OtlpTraceExportRequest;
  eventCount: number;
  warnings: string[];
}

/**
 * Parse raw transcript text and project it into OTel spans + an OTLP export
 * request. Format is auto-detected from content (not file extension).
 */
export function projectTranscriptText(
  text: string,
  options: ProjectTranscriptOptions = {},
): ProjectedTranscript {
  const includeToolOutput = options.includeToolOutput ?? 'truncated';
  const fallbackTimestampMs =
    options.fallbackTimestampMs ?? transcriptFileTimestampMs(options.filePath);
  const transcript = parseAgentTranscript({
    text,
    filePath: options.filePath,
    sourceOverride: options.sourceOverride,
    ...(options.fallbackSessionId ? { fallbackSessionId: options.fallbackSessionId } : {}),
    ...(fallbackTimestampMs !== undefined ? { fallbackTimestampMs } : {}),
  });
  const sanitized = applyTranscriptToolOutputMode(transcript, includeToolOutput);
  const detection = detectAgentTranscriptFormat({ text, filePath: options.filePath });
  const source = options.sourceOverride ?? detection.source ?? transcript.source;
  const spans = projectAgentTranscriptToSpans(sanitized, {
    resourceAttributes: options.resourceAttributes,
  });
  const exportRequest = encodeOtlpTraceExport(spans);
  return {
    source,
    spans,
    exportRequest,
    eventCount: sanitized.events.length,
    warnings: sanitized.warnings ?? [],
  };
}

export { sanitizationForTranscriptToolOutputMode };
