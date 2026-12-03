/**
 * Loads the English error-message locale for the tree-shakable `zod/mini`
 * entrypoint.
 *
 * Unlike the classic `zod` entrypoint, `zod/mini` ships no default locale, so a
 * failed built-in check (minLength, regex, int, ...) otherwise reports a generic
 * "Invalid input" message. Importing this module for side effect restores the
 * English messages surfaced to callers (e.g. predicate-rule parse issues). Only
 * the `en` locale is imported, so bundlers still tree-shake the other ~48
 * locales away.
 *
 * `config()` is idempotent; importing this module from multiple schema modules
 * configures the global zod/mini instance exactly once.
 */
import { config } from 'zod/mini';
import { en } from 'zod/v4/locales';

config(en());
