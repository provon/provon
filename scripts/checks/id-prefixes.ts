/**
 * Check the business identifier prefix registry.
 *
 * Enforces the fixed-width prefix contract:
 *   - every prefix is exactly four lowercase letters;
 *   - the first two letters match the owning domain code;
 *   - entity codes are unique within a domain and prefixes globally.
 * Exit code 1 on the first batch of violations.
 */
import { ID_PREFIX_DOMAINS } from './id-prefix-registry.js';

const PREFIX_RE = /^[a-z]{4}$/;
const errors: string[] = [];
const seenDomains = new Set<string>();
const seenPrefixes = new Set<string>();
let entityCount = 0;

for (const domain of ID_PREFIX_DOMAINS) {
  if (seenDomains.has(domain.code)) {
    errors.push(`duplicate domain code '${domain.code}'`);
  }
  seenDomains.add(domain.code);

  const seenEntityCodes = new Set<string>();

  for (const entry of domain.entities) {
    entityCount += 1;

    if (!PREFIX_RE.test(entry.prefix)) {
      errors.push(`'${entry.entity}': prefix '${entry.prefix}' must be four lowercase letters`);
    }
    if (!entry.prefix.startsWith(domain.code)) {
      errors.push(
        `'${entry.entity}': prefix '${entry.prefix}' must start with domain code '${domain.code}'`,
      );
    }
    const entityCode = entry.prefix.slice(2);
    if (seenEntityCodes.has(entityCode)) {
      errors.push(`'${domain.domain}': duplicate entity code '${entityCode}'`);
    }
    seenEntityCodes.add(entityCode);

    if (seenPrefixes.has(entry.prefix)) {
      errors.push(`'${entry.entity}': prefix '${entry.prefix}' is already registered`);
    }
    seenPrefixes.add(entry.prefix);
  }
}

if (errors.length > 0) {
  for (const error of errors) console.error(`id-prefixes: ${error}`);
  process.exit(1);
}

console.log(`id-prefixes: validated ${entityCount} entities across ${seenDomains.size} domains`);
