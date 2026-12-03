import type {
  RuntimeKeyedActor,
  RuntimeKeyedActorNamespace,
} from '@provon/gateway/usage/keyed-actor';

/**
 * Single-process namespace that serializes per key with a promise chain.
 *
 * Correct only within one process: it holds actors and locks in local memory,
 * so replicas would each keep their own. Use it for single-process deployments
 * and tests; multi-replica deployments need a runtime-backed implementation.
 */
export class InMemoryKeyedActorNamespace<
  TRequest = unknown,
  TResponse = unknown,
> implements RuntimeKeyedActorNamespace<TRequest, TResponse> {
  private readonly actors = new Map<string, RuntimeKeyedActor<TRequest, TResponse>>();
  private readonly locks = new Map<string, Promise<void>>();

  constructor(
    private readonly createActor: (key: string) => RuntimeKeyedActor<TRequest, TResponse>,
  ) {}

  async dispatch(key: string, request: TRequest): Promise<TResponse> {
    const actor = this.actorForKey(key);
    const prior = this.locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chain = prior.then(() => current);
    this.locks.set(key, chain);
    await prior;
    try {
      return await actor.handle(request);
    } finally {
      release();
      if (this.locks.get(key) === chain) this.locks.delete(key);
    }
  }

  private actorForKey(key: string): RuntimeKeyedActor<TRequest, TResponse> {
    const existing = this.actors.get(key);
    if (existing) return existing;
    const actor = this.createActor(key);
    this.actors.set(key, actor);
    return actor;
  }
}
