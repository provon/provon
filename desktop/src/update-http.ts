import { ElectronHttpExecutor } from 'electron-updater/out/electronHttpExecutor.js';
import type { ClientRequest, IncomingMessage } from 'electron';

export const DEFAULT_UPDATE_HTTP_IDLE_TIMEOUT_MS = 60_000;

/** Resolves the per-connection inactivity deadline for update checks and downloads. */
export function resolveUpdateHttpIdleTimeout(env: NodeJS.ProcessEnv): number {
  const raw = env['PROVON_DESKTOP_UPDATE_HTTP_IDLE_TIMEOUT_MS'];
  if (raw === undefined) return DEFAULT_UPDATE_HTTP_IDLE_TIMEOUT_MS;
  if (!/^\d+$/.test(raw)) {
    throw new Error(
      'PROVON_DESKTOP_UPDATE_HTTP_IDLE_TIMEOUT_MS must be an integer from 1000 through 2147483647.',
    );
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1000 || value > 2_147_483_647) {
    throw new Error(
      'PROVON_DESKTOP_UPDATE_HTTP_IDLE_TIMEOUT_MS must be an integer from 1000 through 2147483647.',
    );
  }
  return value;
}

/**
 * Retains electron-updater's transport and proxy handling while bounding silent
 * connections. The deadline resets on every response chunk; active downloads
 * have no total-duration limit.
 */
export class UpdateHttpExecutor extends ElectronHttpExecutor {
  constructor(
    private readonly idleTimeoutMs: number,
    proxyLogin?: ConstructorParameters<typeof ElectronHttpExecutor>[0],
  ) {
    super(proxyLogin);
    if (
      !Number.isSafeInteger(idleTimeoutMs) ||
      idleTimeoutMs < 1000 ||
      idleTimeoutMs > 2_147_483_647
    ) {
      throw new Error('Update HTTP idle timeout must be an integer from 1000 through 2147483647.');
    }
  }

  override addErrorAndTimeoutHandlers(
    request: ClientRequest,
    reject: (error: Error) => void,
  ): void {
    // Electron's ClientRequest has response/close events instead of the Node
    // HTTP socket used by the inherited timeout handler.
    super.addErrorAndTimeoutHandlers(request, reject, this.idleTimeoutMs);
    let response: IncomingMessage | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const stop = (): void => {
      clearTimeout(timer);
      request.off('response', onResponse);
      request.off('abort', stop);
      request.off('error', stop);
      response?.off('data', refresh);
      response?.off('end', stop);
      response?.off('error', stop);
    };
    const refresh = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        stop();
        reject(
          Object.assign(new Error('Provon update connection timed out.'), { code: 'ETIMEDOUT' }),
        );
        request.abort();
      }, this.idleTimeoutMs);
    };
    const onResponse = (incoming: IncomingMessage): void => {
      response = incoming;
      response.on('data', refresh);
      response.once('end', stop);
      response.once('error', stop);
      refresh();
    };
    request.once('response', onResponse);
    request.once('abort', stop);
    request.once('error', stop);
    refresh();
  }
}
