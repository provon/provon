/**
 * Combine the client disconnect signal with an internal gateway abort/timeout
 * signal (parallel checks cancel a raced upstream; LLM checkers bound
 * their own call). Prefers the platform `AbortSignal.any` when available and
 * falls back to a relay controller that forwards either abort.
 */
export function combineAbortSignals(
  clientSignal: AbortSignal | null | undefined,
  gateSignal: AbortSignal | null | undefined,
): AbortSignal {
  if (!clientSignal) return gateSignal ?? new AbortController().signal;
  if (!gateSignal) return clientSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([clientSignal, gateSignal]);
  }
  if (clientSignal.aborted) return clientSignal;
  if (gateSignal.aborted) return gateSignal;
  const controller = new AbortController();
  const abort = () => controller.abort();
  clientSignal.addEventListener('abort', abort, { once: true });
  gateSignal.addEventListener('abort', abort, { once: true });
  return controller.signal;
}
