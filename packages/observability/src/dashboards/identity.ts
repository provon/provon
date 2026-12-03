/**
 * Project dashboard identity mint: fixed prefix `obdb` plus a hyphen-free
 * UUIDv7 hex body rendered by the `uuid` package. The time-ordered body keeps
 * index inserts sequential. Production callers omit the options; tests pass
 * uuid `Version7Options` to reproduce a body. This module serves only the
 * dashboard responsibility and does not expose a generic UUID generator.
 */
import { v7, type Version7Options } from 'uuid';

/** Project dashboard id. */
export function createProjectDashboardId(options?: Version7Options): string {
  return `obdb${v7(options).replace(/-/g, '')}`;
}
