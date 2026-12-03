import { describe, expect, it } from 'vitest';
import { normalizeToolName } from './tools.js';
import {
  OpenApiSpecError,
  openApiSpecTitle,
  openApiToMcpTools,
  parseOpenApiSpec,
} from './openapi.js';

describe('parseOpenApiSpec', () => {
  it('parses a JSON OpenAPI 3 spec', () => {
    const spec = parseOpenApiSpec(
      JSON.stringify({
        openapi: '3.1.0',
        info: { title: 'Petstore', version: '1.0.0' },
        paths: { '/pets': { get: { responses: {} } } },
      }),
    );
    expect(spec.openapi).toBe('3.1.0');
  });

  it('parses a YAML OpenAPI 3 spec', () => {
    const spec = parseOpenApiSpec(`
openapi: 3.0.3
info:
  title: Pets API
  version: 1.0.0
paths:
  /pets:
    get:
      responses:
        '200':
          description: ok
`);
    expect(spec.openapi).toBe('3.0.3');
    expect(openApiSpecTitle(spec)).toBe('Pets API');
  });

  it('rejects empty text', () => {
    expect(() => parseOpenApiSpec('  \n')).toThrow(OpenApiSpecError);
  });

  it('rejects malformed JSON with a JSON-specific message', () => {
    expect(() => parseOpenApiSpec('{"openapi": "3.0.0",')).toThrow(/not valid JSON/);
  });

  it('rejects Swagger 2 specs', () => {
    expect(() =>
      parseOpenApiSpec(JSON.stringify({ swagger: '2.0', paths: { '/pets': {} } })),
    ).toThrow(/OpenAPI 3/);
  });

  it('rejects specs without paths', () => {
    expect(() =>
      parseOpenApiSpec(JSON.stringify({ openapi: '3.0.0', info: { title: 'Empty' } })),
    ).toThrow(/no paths/);
  });

  it('reads a trimmed info.title', () => {
    expect(openApiSpecTitle({ info: { title: '  Acme  ' } })).toBe('Acme');
    expect(openApiSpecTitle({ info: {} })).toBeNull();
    expect(openApiSpecTitle(null)).toBeNull();
  });
});

describe('openApiToMcpTools', () => {
  it('returns no tools for a document without paths', () => {
    expect(openApiToMcpTools({})).toEqual([]);
    expect(openApiToMcpTools(null)).toEqual([]);
  });

  it('emits one normalized tool per path operation', () => {
    const tools = openApiToMcpTools({
      paths: {
        '/users/{id}': {
          get: {
            operationId: 'Get User',
            summary: 'Fetch a user',
            parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          },
        },
      },
    });

    expect(tools).toEqual([
      {
        normalizedToolName: normalizeToolName('Get User'),
        title: 'Fetch a user',
        description: '',
        httpMethod: 'GET',
        httpPath: '/users/{id}',
        inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      },
    ]);
  });

  it('derives a name from method+path when operationId is absent', () => {
    const tools = openApiToMcpTools({
      paths: {
        '/widgets': {
          post: {
            requestBody: { content: { 'application/json': { schema: { type: 'object' } } } },
          },
        },
      },
    });
    expect(tools[0]?.normalizedToolName).toBe(normalizeToolName('post /widgets'));
    expect(tools[0]?.httpMethod).toBe('POST');
  });

  it('merges body properties into the input schema', () => {
    const tools = openApiToMcpTools({
      paths: {
        '/items': {
          put: {
            parameters: [{ name: 'limit', in: 'query', schema: { type: 'number' } }],
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { name: { type: 'string' } },
                    required: ['name'],
                  },
                },
              },
            },
          },
        },
      },
    });
    const schema = tools[0]?.inputSchema as { required?: string[] };
    expect(schema.required).toEqual(['name']);
  });
});
