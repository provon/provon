import { normalizedPath } from '../providers/endpoints.js';
import { parseObject, stringValue } from '../http/json.js';

export function isRealtimePath(path: string): boolean {
  return normalizedPath(path).startsWith('/realtime');
}

export function isRealtimeWebSocketPath(path: string): boolean {
  return normalizedPath(path) === '/realtime' || normalizedPath(path) === '/v1/realtime';
}

function isRealtimeClientSecretsPath(path: string): boolean {
  const normalized = normalizedPath(path);
  return normalized === '/realtime/client_secrets' || normalized === '/v1/realtime/client_secrets';
}

function isRealtimeCallsPath(path: string): boolean {
  const normalized = normalizedPath(path);
  return normalized === '/realtime/calls' || normalized === '/v1/realtime/calls';
}

function isRealtimeTranscriptionSessionsPath(path: string): boolean {
  const normalized = normalizedPath(path);
  return (
    normalized === '/realtime/transcription_sessions' ||
    normalized === '/v1/realtime/transcription_sessions'
  );
}

export function openAIRealtimeHttpPath(path: string, model: string | null): string {
  const normalized = normalizedPath(path);
  if (!isRealtimeCallsPath(normalized) || !model) return normalized;
  const url = new URL(`https://gateway.local${normalized}`);
  url.searchParams.set('model', stripModelProviderPrefix(model));
  return `${url.pathname}${url.search}`;
}

export function normalizeOpenAIRealtimeBody(
  bodyText: string,
  model: string | null,
  path: string,
): string {
  if (!bodyText.trim()) return bodyText;
  if (isRealtimeClientSecretsPath(path)) {
    return normalizeRealtimeClientSecretBody(bodyText, model);
  }
  if (isRealtimeTranscriptionSessionsPath(path)) {
    return normalizeRealtimeTranscriptionSessionBody(bodyText, model);
  }
  return bodyText;
}

export function stripModelProviderPrefix(model: string): string {
  const trimmed = model.trim();
  if (!trimmed.includes('/')) return trimmed;
  const [first, ...rest] = trimmed.split('/').filter(Boolean);
  if (!first || rest.length === 0) return trimmed;
  if (KNOWN_PROVIDER_PREFIXES.has(normalizeProviderPrefix(first))) return rest.join('/');
  return trimmed;
}

export function realtimeModelFromBody(body: Record<string, unknown> | null): string | null {
  if (!body) return null;
  const topLevel = stringValue(body.model);
  if (topLevel) return topLevel;

  const session = parseObject(body.session);
  const sessionModel = stringValue(session.model);
  if (sessionModel) return sessionModel;

  return realtimeTranscriptionModelFromBody(body);
}

function realtimeTranscriptionModelFromBody(body: Record<string, unknown> | null): string | null {
  if (!body) return null;
  const inputAudioTranscription = parseObject(body.input_audio_transcription);
  const legacyModel = stringValue(inputAudioTranscription.model);
  if (legacyModel) return legacyModel;

  const audio = parseObject(body.audio);
  const input = parseObject(audio.input);
  const transcription = parseObject(input.transcription);
  return stringValue(transcription.model) ?? null;
}

function normalizeRealtimeClientSecretBody(bodyText: string, model: string | null): string {
  const root = parseObject(bodyText);
  if (!Object.keys(root).length) return bodyText;

  const session = parseObject(root.session);
  const normalizedModel = normalizeOptionalModel(
    model ?? stringValue(session.model) ?? stringValue(root.model),
  );
  if (normalizedModel) session.model = normalizedModel;
  if (!stringValue(session.type)) session.type = 'realtime';
  stripNestedRealtimeModels(session);

  const { model: _model, ...rest } = root;
  void _model;
  return JSON.stringify({ ...rest, session });
}

function normalizeRealtimeTranscriptionSessionBody(bodyText: string, model: string | null): string {
  const root = parseObject(bodyText);
  if (!Object.keys(root).length) return bodyText;

  const normalizedModel = normalizeOptionalModel(model ?? realtimeTranscriptionModelFromBody(root));
  if (normalizedModel) {
    const inputAudioTranscription = parseObject(root.input_audio_transcription);
    inputAudioTranscription.model = normalizedModel;
    root.input_audio_transcription = inputAudioTranscription;
  }
  stripNestedRealtimeModels(root);
  delete root.model;
  return JSON.stringify(root);
}

function stripNestedRealtimeModels(input: Record<string, unknown>): void {
  stripModelInNestedObject(input, 'input_audio_transcription');

  const audio = parseObject(input.audio);
  if (!Object.keys(audio).length) return;
  const audioInput = parseObject(audio.input);
  if (!Object.keys(audioInput).length) return;
  const transcription = parseObject(audioInput.transcription);
  if (!Object.keys(transcription).length) return;
  const model = normalizeOptionalModel(stringValue(transcription.model));
  if (!model) return;

  transcription.model = model;
  audioInput.transcription = transcription;
  audio.input = audioInput;
  input.audio = audio;
}

function stripModelInNestedObject(parent: Record<string, unknown>, key: string): void {
  const object = parseObject(parent[key]);
  if (!Object.keys(object).length) return;
  const model = normalizeOptionalModel(stringValue(object.model));
  if (!model) return;
  object.model = model;
  parent[key] = object;
}

function normalizeOptionalModel(model: string | null | undefined): string | null {
  if (!model?.trim()) return null;
  return stripModelProviderPrefix(model);
}

function normalizeProviderPrefix(value: string): string {
  return value.trim().toLowerCase().replaceAll('_', '-');
}

const KNOWN_PROVIDER_PREFIXES = new Set(['openai', 'azure', 'openai-compatible']);
