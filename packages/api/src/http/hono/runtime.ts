import type { Hono } from 'hono';
import { createBaseApp, type CreateBaseAppOptions } from './app.js';

export interface CreateApiRuntimeOptions extends CreateBaseAppOptions {
  app?: Hono;
}

export interface ApiRuntime {
  app: Hono;
}

export function createApiRuntime(opts: CreateApiRuntimeOptions): ApiRuntime {
  return { app: opts.app ?? createBaseApp(opts) };
}
