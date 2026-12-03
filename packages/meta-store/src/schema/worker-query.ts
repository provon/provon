import { authAccounts } from './auth.js';
import { projects, users } from './tenancy.js';

export const workerQuerySchema = {
  authAccounts,
  projects,
  users,
} as const;

export type WorkerQuerySchema = typeof workerQuerySchema;
