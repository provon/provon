/**
 * Internal MCP-domain random-id mechanism: a fixed four-letter prefix plus a
 * hyphen-free UUIDv7 hex body rendered by the `uuid` package.
 *
 * This is an internal MCP-domain mechanism, not a shared id toolkit. The named
 * factories for servers, tools, credentials, access policies, and
 * credential-audit events live in the responsibility modules. Production
 * callers omit the options; tests pass uuid `Version7Options` (`msecs` +
 * `random`) to reproduce a body.
 */
import { v7, type Version7Options } from 'uuid';

/** In-domain assembly: the supplied prefix plus a 32-character hyphen-free v7 body. */
export function createPrefixedMcpId(prefix: string, options?: Version7Options): string {
  return `${prefix}${v7(options).replace(/-/g, '')}`;
}
