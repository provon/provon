/**
 * Minimal type seam for `node:async_hooks` on workerd.
 *
 * The Worker tsconfig intentionally keeps `@types/node` out of its type roots,
 * while the runtime provides AsyncLocalStorage under the `nodejs_compat`
 * compatibility flag (wrangler externalizes the module). Only the narrow
 * surface the MCP session pool uses is declared here.
 */
declare module 'node:async_hooks' {
  export class AsyncLocalStorage<T> {
    getStore(): T | undefined;
    run<R>(store: T, callback: () => R): R;
  }
}
