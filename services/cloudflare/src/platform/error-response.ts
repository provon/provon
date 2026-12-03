export function internalErrorResponse(err: unknown): Response {
  console.error('[worker] request failed', err);
  return new Response(
    JSON.stringify({
      error: { code: 'INTERNAL', message: 'Internal Server Error', details: {} },
    }),
    {
      status: 500,
      headers: { 'content-type': 'application/json' },
    },
  );
}
