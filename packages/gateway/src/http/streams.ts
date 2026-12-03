const MAX_STREAM_FRAME_CHARS = 1024 * 1024;

export function isEventStream(headers: Headers): boolean {
  return headers.get('content-type')?.toLowerCase().includes('text/event-stream') ?? false;
}

export function sseTransform(
  mapBlock: (block: string) => string[],
  flushOutput: () => string[],
): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = '';
  const drainBlocks = (
    controller: TransformStreamDefaultController<Uint8Array>,
    searchStart: number,
  ) => {
    let separator = findSseSeparator(buffer, searchStart);
    while (separator) {
      const block = buffer.slice(0, separator.index);
      assertStreamFrameSize(block, 'SSE block');
      buffer = buffer.slice(separator.index + separator.length);
      for (const output of mapBlock(block)) controller.enqueue(encoder.encode(output));
      separator = findSseSeparator(buffer, 0);
    }
    assertStreamFrameSize(buffer, 'SSE block');
  };

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      const searchStart = Math.max(0, buffer.length - 3);
      buffer += decoder.decode(chunk, { stream: true });
      drainBlocks(controller, searchStart);
    },
    flush(controller) {
      const searchStart = Math.max(0, buffer.length - 3);
      buffer += decoder.decode();
      drainBlocks(controller, searchStart);
      if (buffer.trim()) {
        for (const output of mapBlock(buffer)) controller.enqueue(encoder.encode(output));
      }
      for (const output of flushOutput()) controller.enqueue(encoder.encode(output));
    },
  });
}

export function lineTransform(
  mapLine: (line: string) => string[],
  flushOutput: () => string[],
): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = '';
  const drainLines = (
    controller: TransformStreamDefaultController<Uint8Array>,
    searchStart: number,
  ) => {
    let newlineIndex = buffer.indexOf('\n', searchStart);
    while (newlineIndex >= 0) {
      const lineEnd =
        newlineIndex > 0 && buffer[newlineIndex - 1] === '\r' ? newlineIndex - 1 : newlineIndex;
      const line = buffer.slice(0, lineEnd);
      assertStreamFrameSize(line, 'NDJSON line');
      buffer = buffer.slice(newlineIndex + 1);
      const trimmed = line.trim();
      if (trimmed) {
        for (const output of mapLine(trimmed)) controller.enqueue(encoder.encode(output));
      }
      newlineIndex = buffer.indexOf('\n');
    }
    assertStreamFrameSize(buffer, 'NDJSON line');
  };

  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      const searchStart = buffer.length;
      buffer += decoder.decode(chunk, { stream: true });
      drainLines(controller, searchStart);
    },
    flush(controller) {
      const searchStart = buffer.length;
      buffer += decoder.decode();
      drainLines(controller, searchStart);
      if (buffer.trim()) {
        for (const output of mapLine(buffer.trim())) controller.enqueue(encoder.encode(output));
      }
      for (const output of flushOutput()) controller.enqueue(encoder.encode(output));
    },
  });
}

export function sseData(block: string): string {
  return block
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .join('\n')
    .trim();
}

function findSseSeparator(value: string, start: number): { index: number; length: number } | null {
  const separator = /\r?\n\r?\n/g;
  separator.lastIndex = start;
  const match = separator.exec(value);
  return match ? { index: match.index, length: match[0].length } : null;
}

function assertStreamFrameSize(value: string, frame: string): void {
  if (value.length <= MAX_STREAM_FRAME_CHARS) return;
  throw new Error(`${frame} exceeds the ${MAX_STREAM_FRAME_CHARS}-character limit`);
}
