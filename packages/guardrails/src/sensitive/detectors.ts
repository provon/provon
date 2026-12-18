/**
 * Single registry of deterministic sensitive-content detectors.
 *
 * Adding one detector means adding exactly one row here: the compile-time
 * category union, the write-time category allowlist, the placeholder label
 * closure, the streaming fragment scanner, and the masking operator all
 * derive from this table, so a detector can never ship half-wired.
 *
 * `enabledByDefault` decides whether the detector runs when a rule omits
 * `params.categories`. High-confidence identity/financial detectors default
 * on; broad and potentially noisy detectors (scheme URLs, narrow regional
 * formats such as IBAN) default off and must be opted into explicitly.
 */

/**
 * Single registry of deterministic sensitive-content detectors.
 *
 * Adding one detector means adding exactly one row here: the compile-time
 * category union, the write-time category allowlist, the placeholder label
 * closure, the streaming fragment scanner, and the masking operator all
 * derive from this table, so a detector can never ship half-wired.
 *
 * `enabledByDefault` decides whether the detector runs when a rule omits
 * `params.categories`. High-confidence identity/financial detectors default
 * on; broad and potentially noisy detectors (scheme URLs, narrow regional
 * formats such as IBAN) default off and must be opted into explicitly.
 */

export type SensitiveContentKind = 'pii' | 'secret';

export const PII_CATEGORIES = [
  'email',
  'credit_card',
  'ssn',
  'ipv4',
  'phone_number',
  'url',
  'iban',
] as const;
export type PiiCategory = (typeof PII_CATEGORIES)[number];

export const SECRET_CATEGORIES = [
  'openai_api_key',
  'aws_access_key',
  'jwt',
  'private_key',
  'github_token',
  'stripe_api_key',
  'slack_token',
  'google_api_key',
] as const;
export type SecretCategory = (typeof SECRET_CATEGORIES)[number];

export type SensitiveCategory = PiiCategory | SecretCategory;

/** Fixed-width mask used for secrets and as the fallback for unknown categories. */
export const SECRET_MASK = '********';

export interface SensitiveDetectorDefinition {
  kind: SensitiveContentKind;
  category: SensitiveCategory;
  /** Global/unicode regex consumed by `String.matchAll`; must carry the `g` flag. */
  pattern: RegExp;
  /**
   * Cheap substring pre-filter: when present, the regex only runs if the text
   * contains one of these literals.
   */
  requiredLiterals?: readonly string[];
  /** Structural checksum/shape validation applied after the regex matches. */
  validate?: (value: string) => boolean;
  /** Typed placeholder rendered to the model, e.g. `EMAIL_ADDRESS`. */
  placeholderLabel: string;
  /** Irreversible, deterministic human-readable mask. */
  mask: (value: string) => string;
  /** Runs when the rule omits `params.categories`; false means explicit opt-in. */
  enabledByDefault: boolean;
}

/* ---------------- masking primitives ---------------- */

const MASKING_CHAR = '*';

function maskEmail(value: string): string {
  const at = value.lastIndexOf('@');
  const local = value.slice(0, at);
  const domain = value.slice(at);
  return `${local.slice(0, 1)}${MASKING_CHAR.repeat(3)}${domain}`;
}

function maskFromTail(digits: string, visibleTail: number): string {
  const hidden = Math.max(digits.length - visibleTail, visibleTail);
  return MASKING_CHAR.repeat(hidden) + digits.slice(-visibleTail);
}

function maskSsn(value: string): string {
  const digits = value.normalize('NFKC').replace(/\D/g, '');
  return `***-**-${digits.slice(-4)}`;
}

function maskIpv4(value: string): string {
  const firstOctet = value.split('.')[0] ?? '';
  return `${firstOctet}.*.*.*`;
}

function maskDigitsTail(value: string, visibleTail: number): string {
  return maskFromTail(value.normalize('NFKC').replace(/\D/g, ''), visibleTail);
}

function secretMask(): string {
  return SECRET_MASK;
}

/* ---------------- structural validators ---------------- */

function isPlausibleEmail(value: string): boolean {
  const at = value.lastIndexOf('@');
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (value.includes('..') || local.startsWith('.') || local.endsWith('.')) return false;
  return domain
    .split('.')
    .every((label) => label.length > 0 && !label.startsWith('-') && !label.endsWith('-'));
}

function isLuhnCardNumber(value: string): boolean {
  const digits = value.normalize('NFKC').replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let doubleDigit = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = Number(digits[index]);
    if (doubleDigit) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    doubleDigit = !doubleDigit;
  }
  return sum % 10 === 0;
}

function isPlausibleSsn(value: string): boolean {
  const normalized = value.normalize('NFKC');
  const match = /^(\d{3})-(\d{2})-(\d{4})$/.exec(normalized);
  if (!match) return false;
  const area = match[1];
  const group = match[2];
  const serial = match[3];
  if (!area || !group || !serial) return false;
  if (area === '000' || area === '666' || area.startsWith('9')) return false;
  return group !== '00' && serial !== '0000';
}

function isPlausibleIpv4(value: string): boolean {
  return value.split('.').every((octet) => Number(octet) <= 255);
}

/**
 * E.164-style sanity check: 8–12 digits total. The cap sits below the 13-digit
 * payment-card floor so a PAN can never satisfy both detectors. A leading `+`
 * or parenthesised area code is accepted directly; separator-only forms need
 * two non-dot separators and at least ten digits (dots alone describe version
 * numbers, and ISO dates such as `2024-01-15` lack the digit count).
 */
function isPlausiblePhone(value: string): boolean {
  const normalized = value.normalize('NFKC');
  const digits = normalized.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 12) return false;
  if (normalized.includes('+') || normalized.includes('(')) return true;
  const separators = (normalized.match(/[\s-]/g) ?? []).length;
  return separators >= 2 && digits.length >= 10;
}

function isPlausibleUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.hostname.includes('.') || parsed.hostname === 'localhost';
  } catch {
    return false;
  }
}

/**
 * IBAN mod-97 checksum (ISO 7064): move the four-character prefix to the
 * end, map letters to 10–35, and require remainder 1. Length is checked per
 * country to reject well-formed checksums on wrong-length account numbers.
 */
const IBAN_LENGTH_BY_COUNTRY: Record<string, number> = {
  AD: 24,
  AE: 23,
  AT: 20,
  BE: 16,
  BG: 22,
  CH: 21,
  CY: 28,
  CZ: 24,
  DE: 22,
  DK: 18,
  EE: 20,
  ES: 24,
  FI: 18,
  FR: 27,
  GB: 22,
  GR: 27,
  HR: 21,
  HU: 28,
  IE: 22,
  IS: 26,
  IT: 27,
  LI: 21,
  LT: 20,
  LU: 20,
  LV: 21,
  MT: 31,
  NL: 18,
  NO: 15,
  PL: 28,
  PT: 25,
  RO: 24,
  SE: 24,
  SI: 19,
  SK: 24,
  SM: 27,
  VA: 22,
};

function isValidIban(value: string): boolean {
  const iban = value.replace(/\s/g, '').toUpperCase();
  const expectedLength = IBAN_LENGTH_BY_COUNTRY[iban.slice(0, 2)];
  if (!expectedLength || iban.length !== expectedLength) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  const numeric = rearranged.replace(/[A-Z]/g, (letter) => String(letter.charCodeAt(0) - 55));
  if (!/^\d+$/.test(numeric)) return false;
  let remainder = '';
  for (const digit of numeric) {
    const block = (remainder + digit).slice(-9);
    remainder = String(Number(block) % 97);
  }
  return Number(remainder) === 1;
}

/* ---------------- the registry ---------------- */

export const SENSITIVE_DETECTORS: readonly SensitiveDetectorDefinition[] = [
  {
    kind: 'pii',
    category: 'email',
    // Unicode-aware: internationalised domains and non-ASCII local parts.
    // `\p{M}` keeps Brahmic scripts (Thai, Devanagari, …) intact, whose
    // vowel signs are combining marks rather than base letters. Lookarounds
    // bound the address so adjacent prose cannot extend the match.
    pattern:
      /(?<![\p{L}\p{M}0-9._%+-])[\p{L}\p{M}0-9._%+-]+@[\p{L}\p{M}0-9-]+(?:\.[\p{L}\p{M}0-9-]+)*\.[\p{L}\p{M}]{2,}(?![\p{L}\p{M}0-9-])/gu,
    requiredLiterals: ['@'],
    validate: isPlausibleEmail,
    placeholderLabel: 'EMAIL_ADDRESS',
    mask: maskEmail,
    enabledByDefault: true,
  },
  {
    kind: 'pii',
    category: 'credit_card',
    // ASCII/full-width digits with spaces, tabs, newlines, NBSP, hyphens.
    // Dots are deliberately excluded so version/decimal numbers cannot match.
    pattern: /(?<![0-9０-９])(?:[0-9０-９][\s\uFF0D-]*?){13,19}(?![0-9０-９])/g,
    validate: isLuhnCardNumber,
    placeholderLabel: 'CREDIT_CARD',
    mask: (value) => maskDigitsTail(value, 4),
    enabledByDefault: true,
  },
  {
    kind: 'pii',
    category: 'ssn',
    pattern:
      /(?<![0-9０-９])[0-9０-９]{3}(?:-|\uFF0D)[0-9０-９]{2}(?:-|\uFF0D)[0-9０-９]{4}(?![0-9０-９])/g,
    requiredLiterals: ['-', '－'],
    validate: isPlausibleSsn,
    placeholderLabel: 'US_SSN',
    mask: maskSsn,
    enabledByDefault: true,
  },
  {
    kind: 'pii',
    category: 'ipv4',
    // Boundary lookarounds refuse octets embedded in version-like dotted runs.
    pattern: /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g,
    requiredLiterals: ['.'],
    validate: isPlausibleIpv4,
    placeholderLabel: 'IP_ADDRESS',
    mask: maskIpv4,
    enabledByDefault: true,
  },
  {
    kind: 'pii',
    category: 'phone_number',
    // Requires phone structure (leading +, area-code parens, or separator
    // groups) so plain digit runs, dates and order numbers cannot match.
    pattern:
      /(?<![0-9A-Za-z+])(?:\+\d{1,3}[\s-]?)?(?:\(\d{2,4}\)[\s-]?|\d{2,4}[\s.-])\d{2,4}(?:[\s.-]\d{2,6})?(?![0-9A-Za-z])/g,
    validate: isPlausiblePhone,
    placeholderLabel: 'PHONE_NUMBER',
    mask: (value) => maskDigitsTail(value, 4),
    enabledByDefault: true,
  },
  {
    kind: 'pii',
    category: 'url',
    // Scheme-qualified URLs only: bare hostnames are too ambiguous to flag
    // deterministically. Opt-in because ordinary document links are common.
    pattern: /https?:\/\/[^\s<>"'\\)\]}]+/gi,
    requiredLiterals: ['://'],
    validate: isPlausibleUrl,
    placeholderLabel: 'URL',
    mask: secretMask,
    enabledByDefault: false,
  },
  {
    kind: 'pii',
    category: 'iban',
    // ISO 13616: country letters, check digits, then 11–30 BBAN chars.
    // Opt-in: a regional format with narrow demand but strict validation.
    pattern: /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g,
    validate: isValidIban,
    placeholderLabel: 'IBAN',
    mask: (value) => maskFromTail(value.replace(/\s/g, ''), 4),
    enabledByDefault: false,
  },
  {
    kind: 'secret',
    category: 'openai_api_key',
    pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/g,
    requiredLiterals: ['sk-'],
    placeholderLabel: 'OPENAI_API_KEY',
    mask: secretMask,
    enabledByDefault: true,
  },
  {
    kind: 'secret',
    category: 'aws_access_key',
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    requiredLiterals: ['AKIA', 'ASIA'],
    placeholderLabel: 'AWS_ACCESS_KEY',
    mask: secretMask,
    enabledByDefault: true,
  },
  {
    kind: 'secret',
    category: 'jwt',
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    requiredLiterals: ['eyJ'],
    placeholderLabel: 'JWT',
    mask: secretMask,
    enabledByDefault: true,
  },
  {
    kind: 'secret',
    category: 'private_key',
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    requiredLiterals: ['PRIVATE KEY'],
    placeholderLabel: 'PRIVATE_KEY',
    mask: secretMask,
    enabledByDefault: true,
  },
  {
    kind: 'secret',
    category: 'github_token',
    pattern: /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{20,})\b/g,
    requiredLiterals: ['ghp_', 'github_pat_'],
    placeholderLabel: 'GITHUB_TOKEN',
    mask: secretMask,
    enabledByDefault: true,
  },
  {
    kind: 'secret',
    category: 'stripe_api_key',
    pattern: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/g,
    requiredLiterals: ['_live_'],
    placeholderLabel: 'STRIPE_API_KEY',
    mask: secretMask,
    enabledByDefault: true,
  },
  {
    kind: 'secret',
    category: 'slack_token',
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    requiredLiterals: ['xox'],
    placeholderLabel: 'SLACK_TOKEN',
    mask: secretMask,
    enabledByDefault: true,
  },
  {
    kind: 'secret',
    category: 'google_api_key',
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    requiredLiterals: ['AIza'],
    placeholderLabel: 'GOOGLE_API_KEY',
    mask: secretMask,
    enabledByDefault: true,
  },
];

/* ---------------- derived views ---------------- */

function categoriesOf(
  kind: SensitiveContentKind,
  filter: (detector: SensitiveDetectorDefinition) => boolean,
): readonly SensitiveCategory[] {
  return SENSITIVE_DETECTORS.filter((detector) => detector.kind === kind && filter(detector)).map(
    (detector) => detector.category,
  );
}

/** Full write-time allowlist vocabulary, one list per content kind. */
export const SENSITIVE_CATEGORIES: Record<SensitiveContentKind, readonly SensitiveCategory[]> = {
  pii: categoriesOf('pii', () => true) as readonly PiiCategory[],
  secret: categoriesOf('secret', () => true) as readonly SecretCategory[],
};

/**
 * Categories that run when `params.categories` is omitted. Explicitly
 * configured category lists always select from the full vocabulary above.
 */
export const DEFAULT_SENSITIVE_CATEGORIES: Record<
  SensitiveContentKind,
  readonly SensitiveCategory[]
> = {
  pii: categoriesOf('pii', (detector) => detector.enabledByDefault),
  secret: categoriesOf('secret', (detector) => detector.enabledByDefault),
};

/** Closed placeholder-label set used by the redaction token and fragment scanner. */
export const FALLBACK_PLACEHOLDER_LABEL = 'SENSITIVE_VALUE';
export const PLACEHOLDER_LABELS: readonly string[] = [
  ...new Set([
    ...SENSITIVE_DETECTORS.map((detector) => detector.placeholderLabel),
    FALLBACK_PLACEHOLDER_LABEL,
  ]),
];

const DETECTOR_BY_CATEGORY = new Map<string, SensitiveDetectorDefinition>(
  SENSITIVE_DETECTORS.map((detector) => [detector.category, detector]),
);

export function detectorForCategory(category: string): SensitiveDetectorDefinition | undefined {
  return DETECTOR_BY_CATEGORY.get(category);
}

/**
 * Well-known payment provider test PANs. They pass Luhn but are not real cards,
 * so `allowTestCards` suppresses them instead of treating them as leaks.
 */
export const TEST_CARD_PANS = new Set<string>([
  '4242424242424242',
  '4000056655665556',
  '5555555555554444',
  '2223003122003222',
  '5200828282828210',
  '5105105105105100',
  '378282246310005',
  '371449635398431',
  '6011111111111117',
  '6011000990139424',
  '30569309025904',
  '3566002020360505',
  '6200000000000005',
  '4000002500003155',
]);

/**
 * Resolves the detectors in effect for one rule. An explicit `categories`
 * list selects from the full vocabulary; omitting it selects only the
 * default-on detectors for that content kind.
 */
export function selectSensitiveDetectors(
  kind: SensitiveContentKind,
  categories: ReadonlySet<string> | null,
): readonly SensitiveDetectorDefinition[] {
  return SENSITIVE_DETECTORS.filter(
    (detector) =>
      detector.kind === kind &&
      (categories ? categories.has(detector.category) : detector.enabledByDefault),
  );
}
