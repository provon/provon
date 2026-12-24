import { ProvonError } from './errors.js';
import type { HttpTransport } from './http.js';
import { isRecord, normalizeJson } from './json.js';
import {
  expectBoolean,
  expectEnum,
  expectFiniteNumber,
  expectNullableString,
  expectRecord,
  expectString,
  expectStringArray,
  optionalString,
} from './parse.js';
import type {
  MemoryCitation,
  MemoryContext,
  MemoryContextRequest,
  MemoryDeleteResult,
  MemoryKind,
  MemoryLayer,
  MemoryList,
  MemoryListRequest,
  MemoryRecord,
  MemorySearchRequest,
  MemorySyncRequest,
  MemorySyncResult,
  MemoryUpdateRequest,
  MemoriesApi,
  ProjectRequestOptions,
} from './types.js';

const MEMORY_KINDS = [
  'user_preference',
  'project_convention',
  'architecture_decision',
  'environment_fact',
  'workflow',
] as const;
const MEMORY_STATUSES = ['active', 'invalid'] as const;
const MEMORY_LAYERS = ['baseline', 'recall'] as const;
const MEMORY_CONTEXT_TIMEOUT_MS = 4_000;
const MAX_QUERY_CHARS = 200;

function invalidRequest(message: string): ProvonError {
  return new ProvonError(message, { code: 'invalid_request' });
}

function resolveProjectId(options: ProjectRequestOptions): string | undefined {
  if (options.projectId === undefined) return undefined;
  if (typeof options.projectId !== 'string' || options.projectId.length === 0) {
    throw invalidRequest('projectId must be a non-empty string.');
  }
  return options.projectId;
}

function memoriesPath(projectId: string | undefined, suffix: string): string {
  if (projectId !== undefined) {
    return `/v1/projects/${encodeURIComponent(projectId)}/memories${suffix}`;
  }
  return `/v1/memories${suffix}`;
}

function requireMemoryId(memoryId: string): string {
  if (typeof memoryId !== 'string' || memoryId.length === 0) {
    throw invalidRequest('memoryId must be a non-empty string.');
  }
  return memoryId;
}

function optionalQuery(request: { query?: string }): string | undefined {
  if (request.query === undefined) return undefined;
  if (typeof request.query !== 'string') throw invalidRequest('query must be a string.');
  const trimmed = request.query.trim().slice(0, MAX_QUERY_CHARS);
  return trimmed.length > 0 ? trimmed : undefined;
}

function validateKind(kind: MemoryKind | undefined): MemoryKind | undefined {
  if (kind === undefined) return undefined;
  if (!(MEMORY_KINDS as readonly string[]).includes(kind)) {
    throw invalidRequest(`kind must be one of: ${MEMORY_KINDS.join(', ')}.`);
  }
  return kind;
}

function validateLimit(limit: number | undefined): number | undefined {
  if (limit === undefined) return undefined;
  if (!Number.isInteger(limit) || limit <= 0) {
    throw invalidRequest('limit must be a positive integer.');
  }
  return limit;
}

function parseCitation(value: unknown, path: string): MemoryCitation {
  const raw = expectRecord(value, path);
  const citation: MemoryCitation = {
    conversationId: expectString(raw.conversationId, `${path}.conversationId`),
  };
  for (const key of ['traceId', 'spanId', 'evidenceRef', 'excerpt'] as const) {
    const field = optionalString(raw, key, path);
    if (field !== undefined) citation[key] = field;
  }
  return citation;
}

function parseMemoryRecord(value: unknown, path: string): MemoryRecord {
  const raw = expectRecord(value, path);
  const record: MemoryRecord = {
    id: expectString(raw.id, `${path}.id`),
    projectId: expectString(raw.projectId, `${path}.projectId`),
    ruleId: expectString(raw.ruleId, `${path}.ruleId`),
    kind: expectEnum(raw.kind, MEMORY_KINDS, `${path}.kind`),
    status: expectEnum(raw.status, MEMORY_STATUSES, `${path}.status`),
    content: expectString(raw.content, `${path}.content`),
    topics: expectStringArray(raw.topics, `${path}.topics`),
    confidence: expectFiniteNumber(raw.confidence, `${path}.confidence`),
    fingerprint: expectString(raw.fingerprint, `${path}.fingerprint`),
    citations: expectArrayOfCitations(raw.citations, `${path}.citations`),
    createdAt: expectFiniteNumber(raw.createdAt, `${path}.createdAt`),
    updatedAt: expectFiniteNumber(raw.updatedAt, `${path}.updatedAt`),
    revision: expectFiniteNumber(raw.revision, `${path}.revision`),
  };
  if (raw.title !== undefined && raw.title !== null) {
    record.title = expectString(raw.title, `${path}.title`);
  }
  return record;
}

function expectArrayOfCitations(value: unknown, path: string): MemoryCitation[] {
  if (!Array.isArray(value)) {
    throw new ProvonError(`Provon returned an invalid response: ${path} must be an array.`, {
      code: 'invalid_response',
    });
  }
  return value.map((item, index) => parseCitation(item, `${path}[${index}]`));
}

function parseMemoryListBody(value: unknown): MemoryList {
  const raw = expectRecord(value, 'response');
  if (!Array.isArray(raw.memories)) {
    throw new ProvonError(
      'Provon returned an invalid response: response.memories must be an array.',
      {
        code: 'invalid_response',
      },
    );
  }
  return {
    memories: raw.memories.map((item, index) =>
      parseMemoryRecord(item, `response.memories[${index}]`),
    ),
  };
}

export class MemoriesApiImpl implements MemoriesApi {
  constructor(private readonly http: HttpTransport) {}

  async context(
    request: MemoryContextRequest = {},
    options: ProjectRequestOptions = {},
  ): Promise<MemoryContext> {
    const layer: MemoryLayer = request.layer ?? 'recall';
    if (!(MEMORY_LAYERS as readonly string[]).includes(layer)) {
      throw invalidRequest("layer must be 'baseline' or 'recall'.");
    }
    const query = optionalQuery(request);
    const limit = validateLimit(request.limit ?? (layer === 'recall' ? 8 : undefined));
    const response = await this.http.requestJson({
      method: 'GET',
      path: memoriesPath(resolveProjectId(options), '/context'),
      query: { layer, q: query, limit },
      options,
      defaultTimeoutMs: MEMORY_CONTEXT_TIMEOUT_MS,
    });
    const raw = expectRecord(response, 'response');
    const list = parseMemoryListBody(raw);
    const context = expectNullableString(raw.context, 'response.context');
    return {
      context: context !== null && context.trim().length > 0 ? context : null,
      memories: list.memories,
    };
  }

  async list(
    request: MemoryListRequest = {},
    options: ProjectRequestOptions = {},
  ): Promise<MemoryList> {
    const kind = validateKind(request.kind);
    if (
      request.status !== undefined &&
      request.status !== 'all' &&
      !(MEMORY_STATUSES as readonly string[]).includes(request.status)
    ) {
      throw invalidRequest("status must be 'active', 'invalid' or 'all'.");
    }
    if (request.offset !== undefined && (!Number.isInteger(request.offset) || request.offset < 0)) {
      throw invalidRequest('offset must be a non-negative integer.');
    }
    const response = await this.http.requestJson({
      method: 'GET',
      path: memoriesPath(resolveProjectId(options), ''),
      query: {
        kind,
        status: request.status,
        q: optionalQuery(request),
        limit: validateLimit(request.limit),
        offset: request.offset,
      },
      options,
    });
    return parseMemoryListBody(response);
  }

  async search(
    request: MemorySearchRequest = {},
    options: ProjectRequestOptions = {},
  ): Promise<MemoryList> {
    const response = await this.http.requestJson({
      method: 'GET',
      path: memoriesPath(resolveProjectId(options), '/search'),
      query: {
        kind: validateKind(request.kind),
        q: optionalQuery(request),
        limit: validateLimit(request.limit),
      },
      options,
    });
    return parseMemoryListBody(response);
  }

  async sync(
    request: MemorySyncRequest,
    options: ProjectRequestOptions = {},
  ): Promise<MemorySyncResult> {
    const raw = request as unknown;
    if (!isRecord(raw) || !Array.isArray(raw.entries)) {
      throw invalidRequest('entries must be an array.');
    }
    const body = normalizeJson({ entries: raw.entries }, 'sync request');
    if (!isRecord(body)) throw invalidRequest('sync request must be an object.');
    const response = await this.http.requestJson({
      method: 'POST',
      path: memoriesPath(resolveProjectId(options), '/sync'),
      json: body,
      options,
    });
    const payload = expectRecord(response, 'response');
    const syncedRaw = payload.synced;
    if (!Array.isArray(syncedRaw)) {
      throw new ProvonError(
        'Provon returned an invalid response: response.synced must be an array.',
        {
          code: 'invalid_response',
        },
      );
    }
    const synced = syncedRaw.map((item, index) => {
      const record = expectRecord(item, `response.synced[${index}]`);
      return {
        id: expectString(record.id, `response.synced[${index}].id`),
        fingerprint: expectString(record.fingerprint, `response.synced[${index}].fingerprint`),
      };
    });
    return {
      created: expectFiniteNumber(payload.created, 'response.created'),
      updated: expectFiniteNumber(payload.updated, 'response.updated'),
      upserted: expectFiniteNumber(payload.upserted, 'response.upserted'),
      synced,
      tombstonedFingerprints: expectStringArray(
        payload.tombstonedFingerprints,
        'response.tombstonedFingerprints',
      ),
      conflictedFingerprints: expectStringArray(
        payload.conflictedFingerprints,
        'response.conflictedFingerprints',
      ),
    };
  }

  async get(memoryId: string, options: ProjectRequestOptions = {}): Promise<MemoryRecord> {
    const id = requireMemoryId(memoryId);
    const response = await this.http.requestJson({
      method: 'GET',
      path: memoriesPath(resolveProjectId(options), `/${encodeURIComponent(id)}`),
      options,
    });
    const raw = expectRecord(response, 'response');
    return parseMemoryRecord(raw.memory, 'response.memory');
  }

  async update(
    memoryId: string,
    request: MemoryUpdateRequest,
    options: ProjectRequestOptions = {},
  ): Promise<MemoryRecord> {
    const id = requireMemoryId(memoryId);
    const raw = request as unknown;
    if (!isRecord(raw)) throw invalidRequest('memory update must be an object.');
    const patch: Record<string, unknown> = {};
    if (raw.content !== undefined) {
      if (typeof raw.content !== 'string') throw invalidRequest('content must be a string.');
      patch.content = raw.content;
    }
    if (raw.title !== undefined) {
      if (raw.title !== null && typeof raw.title !== 'string') {
        throw invalidRequest('title must be a string or null.');
      }
      patch.title = raw.title;
    }
    if (raw.status !== undefined) {
      if (
        typeof raw.status !== 'string' ||
        !(MEMORY_STATUSES as readonly string[]).includes(raw.status)
      ) {
        throw invalidRequest("status must be 'active' or 'invalid'.");
      }
      patch.status = raw.status;
    }
    const body = normalizeJson(patch, 'memory update');
    if (!isRecord(body)) throw invalidRequest('memory update must be an object.');
    const response = await this.http.requestJson({
      method: 'PATCH',
      path: memoriesPath(resolveProjectId(options), `/${encodeURIComponent(id)}`),
      json: body,
      options,
    });
    const payload = expectRecord(response, 'response');
    return parseMemoryRecord(payload.memory, 'response.memory');
  }

  async delete(memoryId: string, options: ProjectRequestOptions = {}): Promise<MemoryDeleteResult> {
    const id = requireMemoryId(memoryId);
    const response = await this.http.requestJson({
      method: 'DELETE',
      path: memoriesPath(resolveProjectId(options), `/${encodeURIComponent(id)}`),
      options,
    });
    const raw = expectRecord(response, 'response');
    return { deleted: expectBoolean(raw.deleted, 'response.deleted') };
  }
}
