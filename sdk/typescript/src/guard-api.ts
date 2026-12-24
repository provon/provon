import type { Provon } from './client.js';
import type { GuardRuntime } from './guard-runtime.js';
import { GuardSession } from './session.js';
import type {
  GuardApi,
  GuardOptions,
  GuardRequest,
  GuardSessionOptions,
  GuardVerdict,
  FailureHandling,
  JsonObject,
} from './types.js';

/** `provon.guard` 的实现：只做路由，不持有独立传输状态。 */
export class GuardApiImpl implements GuardApi {
  constructor(
    private readonly runtime: GuardRuntime,
    private readonly client: Provon,
  ) {}

  get failureHandling(): FailureHandling {
    return this.runtime.failureHandling;
  }

  decide(request: GuardRequest, options?: GuardOptions): Promise<GuardVerdict> {
    return this.runtime.decide(request, options);
  }

  decideEnvelope(envelope: JsonObject, options?: GuardOptions): Promise<GuardVerdict> {
    return this.runtime.decideEnvelope(envelope, options);
  }

  session(options: GuardSessionOptions): GuardSession {
    return new GuardSession(this.client, options);
  }
}
