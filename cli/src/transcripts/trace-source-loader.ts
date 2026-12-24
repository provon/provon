import { projectAgentTranscriptToSpans } from './otel-projection.js';
import { parseAgentTranscript } from './parser.js';
import { discoverAgentTranscriptFiles, readTranscriptFileText } from './files.js';
import {
  importFromFile,
  type ImportFormat,
  type ImportResult,
} from '@provon/observability/import/import-source';
import { createOtlpProtobufDecoders } from '@provon/observability/otlp/protobuf';
import type { OTelSpan } from '@provon/telemetry-schema';
import { readFile, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { errorMessage } from '../cli-errors.js';

export const TRACE_SOURCE_INPUT_FORMATS = [
  'auto',
  'transcript',
  'otlp-json',
  'otlp-protobuf',
  'provon-spans',
] as const;

export type TraceSourceInputFormat = (typeof TRACE_SOURCE_INPUT_FORMATS)[number];

interface TraceSourceLoadResult {
  source: string;
  inputFormat: Exclude<TraceSourceInputFormat, 'auto'>;
  files: string[];
  spans: OTelSpan[];
  rejected: Array<{ file: string; index: number; reason: string }>;
  warnings: string[];
}

const otlpProtobufDecoders = createOtlpProtobufDecoders();

export async function loadTraceSource(input: {
  source: string;
  format?: TraceSourceInputFormat;
  readStdin: () => Promise<Uint8Array>;
}): Promise<TraceSourceLoadResult> {
  const format = input.format ?? 'auto';
  if (input.source === '-') {
    const bytes = await input.readStdin();
    return loadTraceFile({
      file: '<stdin>',
      bytes,
      format,
    });
  }

  const sourcePath = resolve(input.source);
  const info = await stat(sourcePath);
  if (info.isDirectory()) {
    return loadTraceDirectory(sourcePath, format);
  }
  if (!info.isFile()) {
    throw new Error(`Trace source is not a file or directory: ${sourcePath}`);
  }
  return loadTraceFile({
    file: sourcePath,
    bytes: await readFile(sourcePath),
    format,
    mtimeMs: info.mtimeMs,
  });
}

async function loadTraceDirectory(
  rootPath: string,
  format: TraceSourceInputFormat,
): Promise<TraceSourceLoadResult> {
  const bundleSpansPath = join(rootPath, 'spans.jsonl');
  if ((format === 'auto' || format === 'provon-spans') && (await isFile(bundleSpansPath))) {
    const result = await loadTraceFile({
      file: bundleSpansPath,
      bytes: await readFile(bundleSpansPath),
      format: 'provon-spans',
    });
    return {
      ...result,
      source: rootPath,
      warnings: [...result.warnings, 'Loaded Provon trace bundle spans.jsonl.'],
    };
  }
  if (format !== 'auto' && format !== 'transcript') {
    throw new Error(`Input format ${format} requires a file, not a directory.`);
  }

  const files = await discoverAgentTranscriptFiles(rootPath);
  const spans: OTelSpan[] = [];
  const warnings: string[] = [];
  for (const file of files) {
    try {
      const transcript = parseAgentTranscript({
        text: await readTranscriptFileText(file),
        filePath: file.path,
        fallbackTimestampMs: file.mtimeMs,
      });
      spans.push(...projectAgentTranscriptToSpans(transcript));
      warnings.push(...transcript.warnings.map((warning) => `${file.path}: ${warning}`));
    } catch (error) {
      warnings.push(`${file.path}: ${errorMessage(error)}`);
    }
  }
  return completeResult({
    source: rootPath,
    inputFormat: 'transcript',
    files: files.map((file) => file.path),
    spans,
    rejected: [],
    warnings,
  });
}

async function loadTraceFile(input: {
  file: string;
  bytes: Uint8Array;
  format: TraceSourceInputFormat;
  mtimeMs?: number;
}): Promise<TraceSourceLoadResult> {
  if (input.bytes.byteLength === 0) {
    throw new Error(`Trace source is empty: ${input.file}`);
  }
  if (input.format === 'transcript') {
    return loadTranscriptBytes(input.file, input.bytes, input.mtimeMs);
  }
  if (input.format !== 'auto') {
    return loadImportedBytes(input.file, input.bytes, input.format);
  }
  if (
    input.file !== '<stdin>' &&
    /\.(?:pb|protobuf|otlp)$/i.test(input.file) &&
    !looksLikeJson(input.bytes)
  ) {
    return loadImportedBytes(input.file, input.bytes, 'otlp-protobuf');
  }

  const imported = await importTraceBytes(input.file, input.bytes);
  if (recognizedImport(imported, input.bytes)) {
    return importedResult(input.file, imported);
  }
  return loadTranscriptBytes(input.file, input.bytes, input.mtimeMs);
}

function loadTranscriptBytes(
  file: string,
  bytes: Uint8Array,
  mtimeMs?: number,
): TraceSourceLoadResult {
  const transcript = parseAgentTranscript({
    text: new TextDecoder().decode(bytes),
    filePath: file === '<stdin>' ? undefined : file,
    ...(mtimeMs !== undefined ? { fallbackTimestampMs: mtimeMs } : {}),
  });
  return completeResult({
    source: file,
    inputFormat: 'transcript',
    files: [file],
    spans: projectAgentTranscriptToSpans(transcript),
    rejected: [],
    warnings: transcript.warnings,
  });
}

async function loadImportedBytes(
  file: string,
  bytes: Uint8Array,
  format: Exclude<TraceSourceInputFormat, 'auto' | 'transcript'>,
): Promise<TraceSourceLoadResult> {
  return importedResult(file, await importTraceBytes(file, bytes, format));
}

async function importTraceBytes(
  file: string,
  bytes: Uint8Array,
  format?: ImportFormat,
): Promise<ImportResult> {
  return importFromFile(
    {
      bytes,
      filename: file === '<stdin>' ? undefined : basename(file),
      ...(format ? { format } : {}),
    },
    { protobufDecoders: otlpProtobufDecoders },
  );
}

function importedResult(file: string, result: ImportResult): TraceSourceLoadResult {
  return completeResult({
    source: file,
    inputFormat: result.format,
    files: [file],
    spans: result.spans,
    rejected: result.rejected.map((item) => ({ file, ...item })),
    warnings: [],
  });
}

function recognizedImport(result: ImportResult, bytes: Uint8Array): boolean {
  if (result.spans.length > 0) return true;
  if (result.rejected.some((item) => item.reason !== 'unrecognized import format')) return true;
  const head = new TextDecoder().decode(bytes.subarray(0, 4096));
  return result.format === 'otlp-json' && /"resourceSpans"|"scopeSpans"/.test(head);
}

function looksLikeJson(bytes: Uint8Array): boolean {
  const head = new TextDecoder().decode(bytes.subarray(0, 64)).trimStart();
  return head.startsWith('{') || head.startsWith('[');
}

function completeResult(input: TraceSourceLoadResult): TraceSourceLoadResult {
  const spans = dedupeSpans(input.spans);
  if (spans.length === 0) {
    const rejected = input.rejected.map((item) => item.reason).join('; ');
    throw new Error(
      rejected
        ? `No valid spans found in ${input.source}: ${rejected}`
        : `No valid spans found in ${input.source}.`,
    );
  }
  return { ...input, spans };
}

function dedupeSpans(spans: readonly OTelSpan[]): OTelSpan[] {
  const byIdentity = new Map<string, OTelSpan>();
  for (const span of spans) {
    byIdentity.set(`${span.trace_id}:${span.span_id}`, span);
  }
  return [...byIdentity.values()].sort(
    (left, right) =>
      left.start_ms - right.start_ms ||
      left.trace_id.localeCompare(right.trace_id) ||
      left.span_id.localeCompare(right.span_id),
  );
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}
