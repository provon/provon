import { describe, expect, it } from 'vitest';
import { ApiError, apiErrorBody, apiErrorResponse, jsonErrorResponse } from './responses.js';

describe('API error responses', () => {
  it('serializes ApiError into the { error: { code, message, details } } envelope', async () => {
    const error = new ApiError(422, 'INVALID_REQUEST', 'Request validation failed', {
      fields: { name: ['Required'] },
    });

    expect(apiErrorBody(error)).toEqual({
      error: {
        code: 'INVALID_REQUEST',
        message: 'Request validation failed',
        details: { fields: { name: ['Required'] } },
      },
    });

    const response = apiErrorResponse(error);
    expect(response.status).toBe(422);
    expect(response.headers.get('content-type')).toBe('application/json');
    await expect(response.json()).resolves.toEqual(apiErrorBody(error));
  });

  it('keeps jsonErrorResponse compatible and defaults details to an empty object', async () => {
    const response = jsonErrorResponse(403, 'FORBIDDEN', 'Access denied');

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: 'FORBIDDEN',
        message: 'Access denied',
        details: {},
      },
    });
  });

  it('accepts structured details through jsonErrorResponse', async () => {
    const response = jsonErrorResponse(400, 'INVALID_REQUEST', 'Invalid query', {
      query: { limit: 'Must be a positive integer' },
    });

    await expect(response.json()).resolves.toEqual({
      error: {
        code: 'INVALID_REQUEST',
        message: 'Invalid query',
        details: {
          query: { limit: 'Must be a positive integer' },
        },
      },
    });
  });
});
