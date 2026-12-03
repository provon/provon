/**
 * Serialized, per-key actors.
 *
 * Some state must be mutated one request at a time per key — a project's credit
 * ledger, a usage counter — while different keys proceed in parallel. This is
 * the contract for that: a namespace routes a request to the actor owning a key
 * and guarantees no two requests for the same key overlap.
 *
 */
export interface RuntimeKeyedActorNamespace<TRequest = unknown, TResponse = unknown> {
  dispatch(key: string, request: TRequest): Promise<TResponse>;
}

export interface RuntimeKeyedActor<TRequest = unknown, TResponse = unknown> {
  handle(request: TRequest): Promise<TResponse>;
}
