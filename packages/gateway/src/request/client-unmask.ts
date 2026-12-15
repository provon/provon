/**
 * Transport-framing seam for restoring redaction tokens. The owning
 * capability (guardrails) provides the token grammar and restore semantics
 * through an adapter; gateway only frames chunks/SSE and must not depend on
 * that domain.
 */
export interface ClientUnmaskTextStream {
  transform: (chunkText: string) => string;
  flush: () => string;
}

export interface ClientUnmaskRedactor {
  restore: (text: string) => string;
  hasDanglingToken: (text: string) => boolean;
  createRestoreStream: () => ClientUnmaskTextStream;
}

export interface ClientUnmaskTransform {
  transform: (chunk: Uint8Array) => Uint8Array;
  flush: () => Uint8Array | null;
}

/** Decode and restore approved input tokens while preserving response framing. */
export function createClientUnmaskTransform(
  redactor: ClientUnmaskRedactor,
  eventStream: boolean,
): ClientUnmaskTransform {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  if (eventStream) {
    const sse = createSseUnmaskTransform(redactor);
    return {
      transform: (chunk) => encoder.encode(sse.transform(decoder.decode(chunk, { stream: true }))),
      flush: () => {
        const text = sse.flush() + decoder.decode();
        return text ? encoder.encode(text) : null;
      },
    };
  }

  const restore = redactor.createRestoreStream();
  return {
    transform: (chunk) =>
      encoder.encode(restore.transform(decoder.decode(chunk, { stream: true }))),
    flush: () => {
      const text = restore.flush() + decoder.decode();
      return text ? encoder.encode(text) : null;
    },
  };
}

const EVENT_BOUNDARY = '\n\n';

/**
 * Event-stream restore that preserves valid SSE framing.
 *
 * Complete events with closed tokens are restored in place. An event ending in
 * a dangling redaction token is held until the next event, then structurally
 * merged: when every involved event carries exactly one JSON string leaf,
 * their text values are concatenated, restored as one string and re-emitted in
 * the surviving event. Any shape the merge cannot prove safe falls back to
 * verbatim passthrough — framing stays valid and nothing is partially unmasked.
 */
export function createSseUnmaskTransform(redactor: ClientUnmaskRedactor): {
  transform: (chunkText: string) => string;
  flush: () => string;
} {
  let partial = '';
  let held: string[] = [];

  function splitEvents(buffer: string): { events: string[]; rest: string } {
    const events: string[] = [];
    let remaining = buffer;
    let boundary = remaining.indexOf(EVENT_BOUNDARY);
    while (boundary !== -1) {
      events.push(remaining.slice(0, boundary + EVENT_BOUNDARY.length));
      remaining = remaining.slice(boundary + EVENT_BOUNDARY.length);
      boundary = remaining.indexOf(EVENT_BOUNDARY);
    }
    return { events, rest: remaining };
  }

  function mergeEvents(events: string[]): string | null {
    const parsed: Array<{ event: string; prefix: string; value: unknown }> = [];
    for (const event of events) {
      const lineEnd = event.lastIndexOf('\n');
      const dataLine = event
        .slice(0, lineEnd === -1 ? event.length : lineEnd)
        .split('\n')
        .find((line) => line.startsWith('data:'));
      if (!dataLine) return null;
      const prefix = dataLine.slice(0, dataLine.indexOf(':') + 1);
      const payload = dataLine.slice(dataLine.indexOf(':') + 1).trim();
      let value: unknown;
      try {
        value = JSON.parse(payload);
      } catch {
        return null;
      }
      parsed.push({ event, prefix, value });
    }
    const leaves = parsed.map((entry) => singleStringLeaf(entry.value));
    if (leaves.some((leaf) => leaf === null)) return null;

    const merged = redactor.restore(leaves.map((leaf) => leaf!.value).join(''));
    const survivor = parsed[parsed.length - 1]!;
    setStringLeaf(survivor.value, leaves[leaves.length - 1]!.path, merged);
    return `${survivor.prefix} ${JSON.stringify(survivor.value)}${EVENT_BOUNDARY}`;
  }

  return {
    transform(chunkText: string): string {
      partial += chunkText;
      const { events, rest } = splitEvents(partial);
      partial = rest;
      let output = '';
      for (const event of events) {
        if (held.length > 0) {
          const merged = mergeEvents([...held, event]);
          output += merged ?? [...held, event].join('');
          held = [];
        } else if (redactor.hasDanglingToken(event)) {
          held.push(event);
        } else {
          output += redactor.restore(event);
        }
      }
      return output;
    },
    flush(): string {
      // Held fragments never closed: deliver them verbatim (fail-safe masking)
      // rather than emitting a structurally invented event.
      const pending = held.join('') + partial;
      held = [];
      partial = '';
      return pending;
    },
  };
}

interface StringLeaf {
  path: string[];
  value: string;
}

function singleStringLeaf(value: unknown): StringLeaf | null {
  const found: StringLeaf[] = [];
  const walk = (node: unknown, path: string[]): void => {
    if (typeof node === 'string') {
      found.push({ path, value: node });
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((entry, index) => walk(entry, [...path, String(index)]));
      return;
    }
    if (node && typeof node === 'object') {
      for (const [key, entry] of Object.entries(node)) walk(entry, [...path, key]);
    }
  };
  walk(value, []);
  return found.length === 1 ? found[0]! : null;
}

function setStringLeaf(value: unknown, path: string[], replacement: string): void {
  if (path.length === 0) return;
  let node: unknown = value;
  for (const key of path.slice(0, -1)) {
    node = (node as Record<string, unknown>)[key];
  }
  (node as Record<string, unknown>)[path[path.length - 1]!] = replacement;
}

/**
 * Wraps a response body so the client receives unmasked values while every
 * other consumer keeps reading the redacted response. Used when telemetry does
 * not sample the body itself (the background trace task gets a body-less
 * response), so no client/telemetry tee is in play.
 */
export function responseWithClientUnmask(
  response: Response,
  unmask: ClientUnmaskTransform,
): Response {
  if (!response.body) return response;
  const stream = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      controller.enqueue(unmask.transform(chunk));
    },
    flush(controller) {
      const tail = unmask.flush();
      if (tail) controller.enqueue(tail);
    },
  });
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  return new Response(response.body.pipeThrough(stream), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
