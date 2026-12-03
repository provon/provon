/**
 * OpenAPI 3 -> MCP tool normalization.
 *
 * Parses JSON/YAML OpenAPI specs and turns each path+operation into a
 * normalized MCP tool descriptor: one operation becomes one tool. Tool names
 * reuse the domain's `normalizeToolName` (from `./tools.js`); the JSON input
 * schema is derived from path/query parameters and the JSON request body.
 * This is the standard entry for onboarding enterprise REST services as
 * federated MCP tools.
 *
 * Pure and side-effect free; no network, no validation of remote reachability.
 */

import { parse as parseYaml } from 'yaml';
import { normalizeToolName } from './tools.js';

/** The spec text could not be parsed, or it is not a usable OpenAPI 3 spec. */
export class OpenApiSpecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpenApiSpecError';
  }
}

export interface DiscoveredMcpTool {
  normalizedToolName: string;
  title: string;
  description: string;
  httpMethod: string;
  httpPath: string;
  inputSchema: Record<string, unknown>;
}

const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

/**
 * Validate a parsed value as an OpenAPI 3 spec with at least one path item.
 * Swagger 2.x and arbitrary JSON/YAML are rejected with an actionable message.
 */
export function assertOpenApiSpec(value: unknown): Record<string, unknown> {
  const root = asRecord(value);
  if (!root) {
    throw new OpenApiSpecError('The file must contain an OpenAPI 3 JSON or YAML object.');
  }
  const version = root.openapi;
  if (typeof version !== 'string' || !/^3\.\d+(?:\.\d+)?$/.test(version.trim())) {
    throw new OpenApiSpecError(
      'The file is not an OpenAPI 3 specification (expected an "openapi: 3.x" field). Swagger 2 is not supported.',
    );
  }
  if (!asRecord(root.paths) || Object.keys(root.paths as Record<string, unknown>).length === 0) {
    throw new OpenApiSpecError(
      'The OpenAPI specification declares no paths, so there are no operations to import.',
    );
  }
  return root;
}

/**
 * Parse the raw contents of an uploaded `.json`/`.yaml`/`.yml` spec file into a
 * validated OpenAPI 3 spec. JSON gets a fast path so syntax errors point at the
 * real format; YAML covers the rest (YAML is a JSON superset).
 */
export function parseOpenApiSpec(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    throw new OpenApiSpecError('The OpenAPI file is empty.');
  }
  let value: unknown;
  if (trimmed.startsWith('{')) {
    try {
      value = JSON.parse(trimmed);
    } catch (error) {
      throw new OpenApiSpecError(`The file is not valid JSON: ${errorMessage(error)}`);
    }
  } else {
    try {
      value = parseYaml(trimmed);
    } catch (error) {
      throw new OpenApiSpecError(`The file is not valid YAML: ${errorMessage(error)}`);
    }
  }
  return assertOpenApiSpec(value);
}

/** Extract the spec's human-facing title from `info.title`; null when absent. */
export function openApiSpecTitle(spec: unknown): string | null {
  const info = asRecord(asRecord(spec)?.info);
  const title = info?.title;
  return typeof title === 'string' && title.trim().length > 0 ? title.trim() : null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildInputSchema(operation: any): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  for (const param of Array.isArray(operation?.parameters) ? operation.parameters : []) {
    const name = param?.name;
    if (typeof name !== 'string' || name.length === 0) continue;
    properties[name] = asRecord(param?.schema) ?? { type: 'string' };
    if (param?.required === true) required.push(name);
  }

  const mediaType = asRecord(asRecord(operation?.requestBody)?.content)?.['application/json'];
  const bodySchema = asRecord(asRecord(mediaType)?.schema);
  const bodyProps = asRecord(bodySchema)?.properties;
  if (asRecord(bodyProps)) {
    Object.assign(properties, bodyProps);
    for (const r of Array.isArray(bodySchema?.required) ? (bodySchema.required as unknown[]) : []) {
      if (typeof r === 'string') required.push(r);
    }
  }

  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required: [...new Set(required)] } : {}),
  };
}

/** Convert a parsed OpenAPI document into normalized MCP tool descriptors. */
export function openApiToMcpTools(spec: unknown): DiscoveredMcpTool[] {
  const root = asRecord(spec);
  const paths = asRecord(root?.paths);
  if (!paths) return [];

  const tools: DiscoveredMcpTool[] = [];
  for (const [httpPath, pathItem] of Object.entries(paths)) {
    const pathRecord = asRecord(pathItem);
    if (!pathRecord) continue;
    for (const method of HTTP_METHODS) {
      const operation = asRecord(pathRecord[method]);
      if (!operation) continue;
      const rawId =
        typeof operation.operationId === 'string' && operation.operationId.length > 0
          ? operation.operationId
          : `${method} ${httpPath}`;
      tools.push({
        normalizedToolName: normalizeToolName(rawId),
        title: typeof operation.summary === 'string' ? operation.summary : rawId,
        description: typeof operation.description === 'string' ? operation.description : '',
        httpMethod: method.toUpperCase(),
        httpPath,
        inputSchema: buildInputSchema(operation),
      });
    }
  }
  return tools;
}

/**
 * Best-effort extraction of the upstream base URL from an OpenAPI document's
 * top-level `servers[0].url`. Returns null when the document declares no usable
 * server URL. The OpenAPI executor appends operation paths to this base.
 */
export function openApiBaseUrl(spec: unknown): string | null {
  const root = asRecord(spec);
  const servers = Array.isArray(root?.servers) ? root.servers : [];
  const first = asRecord(servers[0]);
  const url = first?.url;
  return typeof url === 'string' && url.length > 0 ? url : null;
}
