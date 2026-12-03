import { parseJsonRecord } from '../http/json.js';
import { arrayBufferForBody } from '../http/body.js';
import { replaceMultipartFormField } from '../http/multipart-form.js';

export function replaceModel(
  bodyText: string,
  model: string | null,
  body?: Record<string, unknown> | null,
): string {
  if (!model) return bodyText;
  if (body) return JSON.stringify({ ...body, model });
  const parsed = parseJsonRecord(bodyText);
  return parsed ? JSON.stringify({ ...parsed, model }) : bodyText;
}

export function removeModel(bodyText: string, body?: Record<string, unknown> | null): string {
  if (body) {
    const { model: _model, ...rest } = body;
    void _model;
    return JSON.stringify(rest);
  }
  const parsed = parseJsonRecord(bodyText);
  if (!parsed) return bodyText;
  const { model: _model, ...rest } = parsed;
  void _model;
  return JSON.stringify(rest);
}

export function replaceModelBodyInit(input: {
  bodyText: string;
  bodyBytes?: Uint8Array;
  headers?: Headers;
  model: string | null;
}): BodyInit | undefined {
  if (!input.model || !input.bodyBytes) return undefined;
  const contentType = input.headers?.get('content-type')?.toLowerCase() ?? '';
  if (contentType.includes('multipart/form-data')) {
    const replaced = replaceMultipartFormField(input.bodyBytes, 'model', input.model);
    return replaced ? arrayBufferForBody(replaced) : undefined;
  }
  if (contentType.includes('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(input.bodyText);
    if (!params.has('model')) return undefined;
    params.set('model', input.model);
    return arrayBufferForBody(new TextEncoder().encode(params.toString()));
  }
  return undefined;
}
