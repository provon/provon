import { parseJsonRecord } from '../http/json.js';
import { sseData } from '../http/streams.js';
import type { GatewayResponseEndpoint } from './protected-response.js';

type JsonPath = readonly (string | number)[];

/** One decoded response value; paths are RFC 6901 JSON pointers, not queries. */
export interface GatewayResponseContent {
  text: string;
  kind: 'text' | 'tool_arguments';
  location: { path: string };
  key: string;
  update: 'append' | 'replace';
  toolName?: string;
  toolId?: string;
}
interface ResponseField extends GatewayResponseContent {
  keys: JsonPath;
  objectValue: boolean;
}

export function responseContent(
  endpoint: GatewayResponseEndpoint,
  body: Record<string, unknown>,
): ResponseField[] {
  const fields: ResponseField[] = [];
  const add = (
    keys: JsonPath,
    value: unknown,
    kind: GatewayResponseContent['kind'],
    key: string,
    update: 'append' | 'replace' = 'replace',
    name?: unknown,
    id?: unknown,
  ) => {
    if (typeof value !== 'string' && !(kind === 'tool_arguments' && value !== undefined)) return;
    fields.push({
      keys,
      objectValue: typeof value !== 'string',
      text: typeof value === 'string' ? value : JSON.stringify(value),
      kind,
      key,
      update,
      location: { path: '/' + keys.map(pointerToken).join('/') },
      ...(typeof name === 'string' ? { toolName: name } : {}),
      ...(typeof id === 'string' ? { toolId: id } : {}),
    });
  };
  if (endpoint === 'chat-completions') {
    records(body.choices).forEach(([choice, i]) => {
      const delta = record(choice.delta);
      const message = delta ?? record(choice.message);
      if (!message) return;
      const prefix = ['choices', i, delta ? 'delta' : 'message'];
      const slot = typeof choice.index === 'number' ? choice.index : i;
      const update = delta ? 'append' : 'replace';
      if (Array.isArray(message.content)) {
        records(message.content).forEach(([part, j]) => {
          if (part.type === 'text')
            add(
              [...prefix, 'content', j, 'text'],
              part.text,
              'text',
              `choice:${slot}:text:${j}`,
              update,
            );
        });
      } else add([...prefix, 'content'], message.content, 'text', `choice:${slot}:text`, update);
      add([...prefix, 'refusal'], message.refusal, 'text', `choice:${slot}:refusal`, update);
      records(message.tool_calls).forEach(([call, j]) => {
        const fn = record(call.function);
        if (!fn) return;
        const toolSlot = typeof call.index === 'number' ? call.index : j;
        add(
          [...prefix, 'tool_calls', j, 'function', 'arguments'],
          fn.arguments,
          'tool_arguments',
          `choice:${slot}:tool:${toolSlot}`,
          delta ? 'append' : 'replace',
          fn.name,
          call.id,
        );
      });
    });
  } else if (endpoint === 'responses') {
    const type = body.type;
    if (type === 'response.output_text.delta' || type === 'response.output_text.done') {
      add(
        [type.endsWith('delta') ? 'delta' : 'text'],
        type.endsWith('delta') ? body.delta : body.text,
        'text',
        `output:${body.output_index ?? 0}:text:${body.content_index ?? 0}`,
        type.endsWith('delta') ? 'append' : 'replace',
      );
    } else if (
      type === 'response.function_call_arguments.delta' ||
      type === 'response.function_call_arguments.done'
    ) {
      add(
        [type.endsWith('delta') ? 'delta' : 'arguments'],
        type.endsWith('delta') ? body.delta : body.arguments,
        'tool_arguments',
        `output:${body.output_index ?? 0}:tool`,
        type.endsWith('delta') ? 'append' : 'replace',
        body.name,
        body.item_id,
      );
    } else if (type === 'response.output_item.added' || type === 'response.output_item.done') {
      const item = record(body.item);
      if (item?.type === 'function_call')
        add(
          ['item', 'arguments'],
          item.arguments ?? '',
          'tool_arguments',
          `output:${body.output_index ?? 0}:tool`,
          'replace',
          item.name,
          item.call_id ?? item.id,
        );
    } else {
      const response = record(body.response);
      const root = response ?? body;
      const prefix = response ? ['response'] : [];
      records(root.output).forEach(([item, i]) => {
        if (item.type === 'function_call')
          add(
            [...prefix, 'output', i, 'arguments'],
            item.arguments,
            'tool_arguments',
            `output:${i}:tool`,
            'replace',
            item.name,
            item.call_id ?? item.id,
          );
        records(item.content).forEach(([part, j]) => {
          if (part.type === 'output_text' || part.type === 'text')
            add(
              [...prefix, 'output', i, 'content', j, 'text'],
              part.text,
              'text',
              `output:${i}:text:${j}`,
            );
        });
      });
      if (!fields.length)
        add([...prefix, 'output_text'], root.output_text, 'text', 'output:0:text:0');
    }
  } else {
    records(body.content).forEach(([block, i]) => {
      if (block.type === 'text') add(['content', i, 'text'], block.text, 'text', `block:${i}:text`);
      if (block.type === 'tool_use')
        add(
          ['content', i, 'input'],
          block.input,
          'tool_arguments',
          `block:${i}:tool`,
          'replace',
          block.name,
          block.id,
        );
    });
    const block = record(body.content_block);
    const index = body.index ?? 0;
    if (body.type === 'content_block_start' && block) {
      if (block.type === 'text')
        add(['content_block', 'text'], block.text, 'text', `block:${index}:text`);
      if (block.type === 'tool_use')
        add(
          ['content_block', 'input'],
          block.input,
          'tool_arguments',
          `block:${index}:tool`,
          'replace',
          block.name,
          block.id,
        );
    }
    const delta = record(body.delta);
    if (body.type === 'content_block_delta' && delta) {
      if (delta.type === 'text_delta')
        add(['delta', 'text'], delta.text, 'text', `block:${index}:text`, 'append');
      if (delta.type === 'input_json_delta')
        add(
          ['delta', 'partial_json'],
          delta.partial_json,
          'tool_arguments',
          `block:${index}:tool`,
          'append',
        );
    }
  }
  return fields;
}

export class GatewayResponseContentAccumulator {
  private readonly values = new Map<string, GatewayResponseContent>();
  append(content: readonly GatewayResponseContent[]): void {
    for (const item of content) {
      const previous = this.values.get(item.key);
      // Messages starts tool_use with an empty input object before partial_json events.
      const initial =
        previous?.location.path === '/content_block/input' && previous.text === '{}'
          ? ''
          : (previous?.text ?? '');
      this.values.set(item.key, {
        ...previous,
        ...item,
        text: item.update === 'append' ? initial + item.text : item.text,
        toolName: item.toolName ?? previous?.toolName,
        toolId: item.toolId ?? previous?.toolId,
      });
    }
  }
  get content(): GatewayResponseContent[] {
    return [...this.values.values()];
  }
}

/** Rewrites only decoded content fields; all response metadata stays untouched. */
export function rewriteResponseContent(
  bodyText: string,
  endpoint: GatewayResponseEndpoint,
  replacements: readonly { location: { path: string }; text: string }[],
): string {
  const body = parseJsonRecord(bodyText);
  if (!body) return replacements.find((item) => item.location.path === '')?.text ?? bodyText;
  const fields = responseContent(endpoint, body);
  let changed = false;
  for (const field of fields) {
    const replacement = replacements.find((item) => item.location.path === field.location.path);
    if (!replacement || replacement.text === field.text) continue;
    let parent: unknown = body;
    for (const key of field.keys.slice(0, -1))
      parent = (parent as Record<string | number, unknown>)[key];
    (parent as Record<string | number, unknown>)[field.keys.at(-1)!] = field.objectValue
      ? JSON.parse(replacement.text)
      : replacement.text;
    changed = true;
  }
  return changed ? JSON.stringify(body) : bodyText;
}

/** Incremental SSE framing; bounds only a pending event, never accumulates a response. */
class GatewayResponseEventDecoder {
  private readonly decoder = new TextDecoder();
  private pending = '';
  constructor(private readonly maxBytes: number) {}
  push(chunk: Uint8Array, finished = false): string[] {
    this.pending += this.decoder.decode(chunk, { stream: !finished });
    const events: string[] = [];
    let boundary: RegExpExecArray | null;
    while ((boundary = /\r?\n\r?\n/.exec(this.pending))) {
      const end = boundary.index + boundary[0].length;
      const event = this.pending.slice(0, end);
      if (new TextEncoder().encode(event).byteLength > this.maxBytes)
        throw new Error('response_event_too_large');
      events.push(event);
      this.pending = this.pending.slice(end);
    }
    if (new TextEncoder().encode(this.pending).byteLength > this.maxBytes)
      throw new Error('response_event_too_large');
    if (finished && this.pending) {
      events.push(this.pending);
      this.pending = '';
    }
    return events;
  }
}

export function responseContentTransform(
  endpoint: GatewayResponseEndpoint,
  inspect: (
    content: readonly GatewayResponseContent[],
  ) => Promise<readonly { location: { path: string }; text: string }[]>,
  maxEventBytes: number,
): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new GatewayResponseEventDecoder(maxEventBytes);
  const encoder = new TextEncoder();
  const emit = async (
    events: string[],
    controller: TransformStreamDefaultController<Uint8Array>,
  ) => {
    for (const event of events) {
      const replacements = await inspect(responseEventContent(event, endpoint));
      controller.enqueue(encoder.encode(rewriteResponseEvent(event, endpoint, replacements)));
    }
  };
  return new TransformStream({
    transform: (chunk, controller) => emit(decoder.push(chunk), controller),
    flush: (controller) => emit(decoder.push(new Uint8Array(), true), controller),
  });
}

export function responseEventContent(
  event: string,
  endpoint: GatewayResponseEndpoint,
): GatewayResponseContent[] {
  const data = sseData(event);
  if (!data || data === '[DONE]') return [];
  const body = parseJsonRecord(data);
  if (!body) throw new Error('response_event_invalid_json');
  return responseContent(endpoint, body);
}
export function rewriteResponseEvent(
  event: string,
  endpoint: GatewayResponseEndpoint,
  replacements: readonly { location: { path: string }; text: string }[],
): string {
  const data = sseData(event);
  if (!data) return event;
  const rewritten = rewriteResponseContent(data, endpoint, replacements);
  if (rewritten === data) return event;
  const newline = event.includes('\r\n') ? '\r\n' : '\n';
  let emitted = false;
  return event
    .split(/\r?\n/)
    .flatMap((line) => {
      if (!line.startsWith('data:')) return [line];
      if (emitted) return [];
      emitted = true;
      return [`data: ${rewritten}`];
    })
    .join(newline);
}
function pointerToken(value: string | number): string {
  return String(value).replace(/~/g, '~0').replace(/\//g, '~1');
}
function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
function records(value: unknown): [Record<string, unknown>, number][] {
  return Array.isArray(value)
    ? value.flatMap((item, index) => {
        const entry = record(item);
        return entry ? [[entry, index] as [Record<string, unknown>, number]] : [];
      })
    : [];
}
