// Transcript → OTel span projection used by both capture paths.
//
// Both sync backfill and hooks runtime read a local transcript file, detect
// its format, parse it, and project it into OTel spans. This module
// wraps that pipeline so the two paths share one implementation.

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
  const transcript = parseAgentTranscript({
    text,
    filePath: options.filePath,
    sourceOverride: options.sourceOverride,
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
