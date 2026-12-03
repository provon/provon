import type { RuntimeKeyedActorNamespace } from '@provon/gateway/usage/keyed-actor';

export class CloudflareDurableObjectActorNamespace<
  TRequest = unknown,
  TResponse = unknown,
> implements RuntimeKeyedActorNamespace<TRequest, TResponse> {
  constructor(
    private readonly namespace: DurableObjectNamespace,
    private readonly route: string,
  ) {}

  async dispatch(key: string, request: TRequest): Promise<TResponse> {
    const id = this.namespace.idFromName(key);
    const response = await this.namespace.get(id).fetch(`https://provon.internal/${this.route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    });
    if (!response.ok) {
      throw new Error(`runtime actor ${this.route} failed with status ${response.status}`);
    }
    return response.json() as Promise<TResponse>;
  }
}

export function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}
