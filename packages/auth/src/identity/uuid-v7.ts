/**
 * Domain-internal primitive for random auth identifiers: a fixed four-letter
 * prefix concatenated to a hyphen-free UUIDv7 hex body rendered by the `uuid`
 * package.
 *
 * Real identity prefix policies live in the named business factories of
 * users, credentials, email-tokens, and oauth. External packages must call
 * those named factories rather than importing this module. Production callers
 * omit the options; tests pass uuid `Version7Options` (`msecs` + `random`) to
 * reproduce a body.
 */
import { v7, type Version7Options } from 'uuid';

/** Domain-internal assembly: the supplied prefix plus a 32-character hyphen-free v7 body. */
export function createPrefixedAuthId(prefix: string, options?: Version7Options): string {
  return `${prefix}${v7(options).replace(/-/g, '')}`;
}
