import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { listFiles } from '../tooling/files.js';
import { repositoryRoot } from '../tooling/repository.js';

/**
 * Generalization guard for the deterministic diagnosis stack.
 *
 * Discipline enforced here (see packages/diagnostics/AGENTS.md):
 *  - The core may never hardcode benchmark names, benchmark participants,
 *    benchmark case/source literals, or private adapter vocabulary.
 *  - Terminal state (completed/failed/no_terminal_answer), handoff recognition
 *    and taxonomy labels are projected from machine-readable protocol
 *    fields and from the injectable lexicon/environment — never by applying
 *    success/failure wording regexes to assistant/final answer prose inside
 *    detector/fact code.
 *  - Tool behaviour is derived from the morphology regexes / `env.toolBehavior`
 *    catalog — never by `toolName === 'literal'` compares or literal arrays.
 *  - Core production code must never import the eval adapters under
 *    scripts/evaluations; that layer is the adapter home and may be benchmark
 *    specific.
 *
 * Scanned roots (production TS only):
 *  - packages/diagnostics/src                 (the diagnosis engine + facts)
 *  - packages/observability/src/conversation  ((the primary terminal projection))
 *  - cli/src/transcripts                     (the normalized transcript layer;
 *                                              source parsers are excluded because
 *                                              they are allowed to name their source)
 *
 * Excluded everywhere: *.test.ts, __fixtures__/, adapters/, generated .js/.map.
 * Exempt from the prose-regex rules: packages/diagnostics/src/lexicon/ — the
 * sanctioned home for generic cue tables and the negation-aware outcome helpers.
 */

const root = repositoryRoot;

/** Directories that never carry production code, at any depth. */
function isExcludedDirectory(dir: string): boolean {
  return dir.endsWith('/__fixtures__') || dir.endsWith('/adapters');
}

function isProductionTs(file: string): boolean {
  return file.endsWith('.ts') && !file.endsWith('.test.ts');
}

function inSanctionedLexicon(file: string): boolean {
  return file.includes('/lexicon/');
}

const transcriptSourceParsers = new Set(
  ['claude-code.ts', 'codex.ts', 'pi.ts'].map((name) => resolve(root, 'cli/src/transcripts', name)),
);

const scannedFiles: string[] = [];
for (const relativeDir of [
  'packages/diagnostics/src',
  'packages/observability/src/conversation',
  'cli/src/transcripts',
]) {
  scannedFiles.push(
    ...listFiles(resolve(root, relativeDir), {
      extensions: ['.ts'],
      excludeFile: (file) => !isProductionTs(file) || transcriptSourceParsers.has(file),
      excludeDirectory: isExcludedDirectory,
    }),
  );
}

interface LiteralLeakRule {
  label: string;
  pattern: RegExp;
}

/**
 * Known benchmark/source/case literals that must never appear in core.
 * Kept from the original check, plus private adapter vocabulary that previously
 * leaked into core fixtures (the Magentic-One "updated ledger" envelope and the
 * GUI-agent first-person narration style).
 */
const literalLeakRules: readonly LiteralLeakRule[] = [
  { label: 'benchmark name', pattern: /\b(?:ATD|tau-retail|magentic-one)\b/i },
  { label: 'benchmark participant', pattern: /\b(?:WebSurfer|FileSurfer|Orchestrator)\b/ },
  {
    label: 'domain-specific entity field',
    pattern: /\b(?:order_id|new_item_ids|return_payment_method_id)\b/i,
  },
  {
    label: 'benchmark-derived content noun',
    pattern: /\b(?:headstone|eatery)\b/i,
  },
  { label: 'private ledger envelope phrase', pattern: /\bupdated ledger\b/i },
  { label: 'private GUI-agent narration phrase', pattern: /\bviewport shows\b/i },
  { label: 'private OCR narration phrase', pattern: /\bautomatic ocr\b/i },
  // First-person GUI narration. Deliberately case-sensitive: doc comments quote
  // "I clicked / I typed" as examples, and only the lowercase adapter fixture
  // leak form ("i clicked") fires.
  {
    label: 'private first-person GUI narration',
    pattern: /\bi\s+(?:clicked|typed|scrolled|opened|searched|navigated|hovered|selected)\b/,
  },
];

/**
 * Module-scope regex constants encoding a terminal prose decision.
 * A regression of the removed `EXPLICIT_FAILURE_RE` / `SUCCESS_RE` shape.
 */
const terminalRegexConstant =
  /const\s+\w*(?:EXPLICIT_FAILURE|SUCCESS|FAILURE|TERMINAL|DONE|COMPLETED|NON_COMPLETION)\w*_RE\s*=/;

/**
 * An inline regex literal whose source carries run-outcome wording, applied to
 * event text. This is the "prose decides completed/failed" inference the
 * completion contract exists to forbid; the lexicon/ directory is exempted
 * because cue tables are the sanctioned place such wording lives.
 *
 * The boundary `(?:\\b|\b)` is tolerant of the literal `\b` escape sequence an
 * author writes inside the regex source (`/\bunable to\b/i.test(text)`).
 *
 * Two call shapes are policed:
 *  - post-positive (`/re/.text(x)`, `/re/.exec(x)`): the historical regression
 *    shape removed from the observability projection — full outcome vocabulary.
 *  - pre-positive (`x.match(/re/)`): outcome words that do not double as
 *    entity-status vocabulary. The facts layer legitimately reads status words
 *    such as `completed|failed` as data filter predicates ("5 completed orders"),
 *    which is fact extraction, not terminal inference.
 */
const inlineTerminalProseRegexPost =
  /\/[^/\n]*(?:\\b|\b)(?:done|completed|success(?:ful|fully)?|succeeded|failed|failure|unable|could not|cannot)[^/\n]*\/[gimsuy]*\.(?:test|exec)\(/;
const inlineTerminalProseRegexPre =
  /\.match\(\s*\/[^/\n]*(?:\\b|\b)(?:done|success(?:ful|fully)?|succeeded|unable|could not|cannot)[^/\n]*\/[gimsuy]*/;

/** A direct literal tool-name comparison instead of env.toolBehavior. */
const toolNameLiteralCompare = /toolName\s*(?:===|!==)\s*['"`]/;

/** A literal array whitelist matched against toolName instead of morphology. */
const toolNameArrayWhitelist =
  /\[\s*'[^']*'\s*,\s*'[^']*'[^\]]*\]\s*\.\s*includes\(\s*[A-Za-z_$.]*toolName/;

/** Core reaching back into the eval adapters. */
const coreImportingEvalAdapters = /(?:from\s+|import\(\s*)['"][^'"]*scripts\/evaluations/;

interface Violation {
  file: string;
  line: number;
  label: string;
  text: string;
}

const violations: Violation[] = [];

for (const file of scannedFiles) {
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, index) => {
    for (const rule of literalLeakRules) {
      if (rule.pattern.test(line)) {
        violations.push({ file, line: index + 1, label: rule.label, text: line.trim() });
      }
    }
    if (terminalRegexConstant.test(line)) {
      violations.push({
        file,
        line: index + 1,
        label: 'terminal prose regex constant',
        text: line.trim(),
      });
    }
    if (!inSanctionedLexicon(file)) {
      if (inlineTerminalProseRegexPost.test(line)) {
        violations.push({
          file,
          line: index + 1,
          label: 'prose-regex terminal inference',
          text: line.trim(),
        });
      }
      if (inlineTerminalProseRegexPre.test(line)) {
        violations.push({
          file,
          line: index + 1,
          label: 'prose-regex terminal inference',
          text: line.trim(),
        });
      }
    }
    if (toolNameLiteralCompare.test(line)) {
      violations.push({
        file,
        line: index + 1,
        label: 'hardcoded tool-name comparison',
        text: line.trim(),
      });
    }
    if (toolNameArrayWhitelist.test(line)) {
      violations.push({
        file,
        line: index + 1,
        label: 'hardcoded tool-name array whitelist',
        text: line.trim(),
      });
    }
    if (coreImportingEvalAdapters.test(line)) {
      violations.push({
        file,
        line: index + 1,
        label: 'core imports eval adapters',
        text: line.trim(),
      });
    }
  });
}

if (violations.length > 0) {
  console.error('Diagnostics generalization check failed:');
  for (const violation of violations) {
    console.error(`- ${violation.file}:${violation.line}: ${violation.label}: ${violation.text}`);
  }
  process.exitCode = 1;
} else {
  console.log(
    `checked ${scannedFiles.length} production files for benchmark leakage and prose-based inference`,
  );
}
