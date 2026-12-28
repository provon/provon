/**
 * Secret-like content screening for memories.
 *
 * Memories are shared with the whole team and injected into later agent
 * sessions, so credentials must never be remembered: not by extraction (model
 * output is untrusted) and not by API writes. Detection is deliberately
 * conservative — only token shapes and credential assignments that are very
 * unlikely to be ordinary prose match.
 */

export const MEMORY_SECRET_REDACTION = '[redacted-secret]';

/** Token shapes issued by common providers and platforms. */
const SECRET_TOKEN_PATTERNS: readonly RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bxox[baprse]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/gi,
];

/** PEM/PGP private keys carry a newline body; run before the assignment rule. */
const PRIVATE_KEY_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /-----BEGIN PGP PRIVATE KEY BLOCK-----[\s\S]*?(?:-----END PGP PRIVATE KEY BLOCK-----|$)/g,
];

/** `scheme://user:password@host` style URLs. */
const CREDENTIAL_URL_PATTERN = /\b[A-Za-z0-9._%+-]+:[A-Za-z0-9._%+-]+@(?=[^/\s]+)/g;

const SECRET_KEY = String.raw`(?:[A-Za-z0-9_]+_)?(?:token|access[_-]?token|refresh[_-]?token|api[_-]?key|client[_-]?secret|secret|password|passwd|account[_-]?key|access[_-]?key|private[_-]?key)`;

/**
 * `name=value` credentials: quoted values of eight or more characters, or an
 * unquoted value of six+ characters that mixes letters and digits (or is 20+
 * characters long). Prose such as `token: rotate monthly` stays untouched.
 */
const SECRET_ASSIGNMENT_PATTERN = new RegExp(
  String.raw`\b(${SECRET_KEY})\s*[:=]\s*(?:"([^"\r\n]{8,})"|'([^'\r\n]{8,})'|([A-Za-z0-9._~+/=-]{6,}))`,
  'gi',
);

const RANDOM_LOOKING_VALUE = /(?=[A-Za-z0-9._~+/=-]*[A-Za-z])(?=[A-Za-z0-9._~+/=-]*\d)/;

/** `value` with secrets replaced by {@link MEMORY_SECRET_REDACTION}. */
export function redactMemorySecret(value: string): string {
  let redacted = value;
  for (const pattern of PRIVATE_KEY_PATTERNS) {
    redacted = redacted.replace(pattern, MEMORY_SECRET_REDACTION);
  }
  redacted = redacted.replace(CREDENTIAL_URL_PATTERN, `${MEMORY_SECRET_REDACTION}@`);
  redacted = redacted.replace(
    SECRET_ASSIGNMENT_PATTERN,
    (match, key: string, doubleQuoted?: string, singleQuoted?: string, bare?: string) => {
      const raw = doubleQuoted ?? singleQuoted ?? bare ?? '';
      const quoted = doubleQuoted !== undefined || singleQuoted !== undefined;
      if (!quoted && raw.length < 20 && !RANDOM_LOOKING_VALUE.test(raw)) {
        return match;
      }
      return `${key}=${MEMORY_SECRET_REDACTION}`;
    },
  );
  for (const pattern of SECRET_TOKEN_PATTERNS) {
    redacted = redacted.replace(pattern, MEMORY_SECRET_REDACTION);
  }
  return redacted;
}

/** Whether `text` contains a token, key, credentialed URL or credential assignment. */
export function looksLikeMemorySecret(text: string): boolean {
  return redactMemorySecret(text) !== text;
}
