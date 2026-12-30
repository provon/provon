import {
  checkRuleDefinition,
  type CheckRule,
  type CheckRuleConfiguration,
  type DocsStructureConfiguration,
  type DocsTerminologyConfiguration,
  type FileNamingConfiguration,
  type RequiredFilesConfiguration,
  type UiVisualConfiguration,
} from './definitions.js';

/**
 * Renders enabled check rules as agent-facing instructions.
 *
 * Provon does not evaluate work itself: rules are delivered as session
 * context (or as a skill document) and the agent decides which rules apply to
 * its current task and checks its own work against them. Both the
 * session-context and skill renderers share one bounded budget and one
 * instruction vocabulary so every host sees the same standards.
 */

export const CHECK_CONTEXT_MAX_CHARS = 6_000;
export const CHECK_CONTEXT_HEADER =
  'Project check rules (apply the rules that fit your current task):';
export const CHECK_CONTEXT_FOOTER =
  'Before finishing, check your work against the rules that apply to this task. Skip rules that do not apply.';

export interface RenderCheckContextOptions {
  maxChars?: number;
}

function conventionInstruction(configuration: FileNamingConfiguration): string {
  switch (configuration.convention) {
    case 'kebab-case':
      return 'kebab-case (lowercase words separated by hyphens)';
    case 'snake-case':
      return 'snake-case (lowercase words separated by underscores)';
    case 'camel-case':
      return 'camelCase (lowercase first word, capitalized later words)';
    case 'pascal-case':
      return 'PascalCase (every word capitalized)';
    case 'regex':
      return `the regular expression /${configuration.regex ?? ''}/`;
  }
}

function quoteList(values: readonly string[]): string {
  return values.map((value) => `\`${value}\``).join(', ');
}

function renderConfiguration(configuration: CheckRuleConfiguration): string | null {
  switch (configuration.key) {
    case 'file-naming': {
      const include = configuration.include.length
        ? `Check files matching ${quoteList(configuration.include)}`
        : 'Check every source file';
      const exclude = configuration.exclude.length
        ? `, excluding ${quoteList(configuration.exclude)}`
        : '';
      return `${include}${exclude}. Every dot-separated segment of the file stem must follow ${conventionInstruction(configuration)}.`;
    }
    case 'required-files': {
      const files = configuration as RequiredFilesConfiguration;
      if (files.files.length === 0) return null;
      const entries = files.files
        .map(
          (file) =>
            `\`${file.pattern}\`${file.nonEmpty ? ' (must exist and be non-empty)' : ' (must exist)'}`,
        )
        .join(', ');
      return `Check that the deliverable includes: ${entries}.`;
    }
    case 'docs-terminology': {
      const docs = configuration as DocsTerminologyConfiguration;
      if (docs.terms.length === 0) return null;
      const terms = docs.terms
        .map((term) => `prefer \`${term.prefer}\` instead of ${quoteList(term.avoid)}`)
        .join('; ');
      const matching = docs.include.length
        ? `Check documents matching ${quoteList(docs.include)}`
        : 'Check every document';
      return `${matching} (${docs.caseSensitive ? 'case-sensitive' : 'case-insensitive'}): ${terms}.`;
    }
    case 'docs-structure': {
      const docs = configuration as DocsStructureConfiguration;
      if (docs.requiredHeadings.length === 0) return null;
      const matching = docs.include.length
        ? `Check documents matching ${quoteList(docs.include)}`
        : 'Check every document';
      return `${matching}. Required Markdown headings (case-insensitive): ${quoteList(docs.requiredHeadings)}.`;
    }
    case 'ui-visual': {
      const visual = configuration as UiVisualConfiguration;
      if (!visual.rubric.trim()) return null;
      const matching = visual.include.length
        ? `Review files matching ${quoteList(visual.include)}`
        : 'Review the deliverable';
      return `${matching} against this rubric: ${visual.rubric.trim()}`;
    }
  }
}

/** Renders one enabled rule as an instruction line, or null when it is a no-op. */
export function renderCheckRuleInstruction(rule: CheckRule): string | null {
  if (rule.status !== 'enabled') return null;
  const definition = checkRuleDefinition(rule.key);
  const body = renderConfiguration(rule.configuration);
  if (!body) return null;
  return `- ${definition.name} (${rule.key}): ${body}`;
}

function renderBody(
  rules: readonly CheckRule[],
  maxChars: number,
): {
  lines: string[];
  omittedCount: number;
} {
  const lines: string[] = [];
  let omitted = 0;
  let used = 0;
  for (const rule of rules) {
    const line = renderCheckRuleInstruction(rule);
    if (!line) continue;
    if (used + line.length + 1 > maxChars) {
      omitted += 1;
      continue;
    }
    lines.push(line);
    used += line.length + 1;
  }
  return { lines, omittedCount: omitted };
}

function appendOmissionNote(
  lines: string[],
  omittedCount: number,
  maxChars: number,
  noun: string,
): string[] {
  if (omittedCount === 0) return lines;
  const note = `… ${omittedCount} more check rule${omittedCount === 1 ? '' : 's'} omitted because the ${noun} reached its ${maxChars}-character limit.`;
  const next = [...lines];
  while (next.length > 0 && next.join('\n').length + note.length + 1 > maxChars) {
    next.pop();
  }
  next.push(note);
  return next;
}

/**
 * Renders enabled check rules as one bounded session-context block. Returns
 * null when no enabled rule has actionable criteria.
 */
export function renderCheckContext(
  rules: readonly CheckRule[],
  options: RenderCheckContextOptions = {},
): string | null {
  const maxChars = options.maxChars ?? CHECK_CONTEXT_MAX_CHARS;
  const header = CHECK_CONTEXT_HEADER;
  const footer = CHECK_CONTEXT_FOOTER;
  const budget = Math.max(200, maxChars - header.length - footer.length - 4);
  const { lines, omittedCount } = renderBody(rules, budget);
  if (lines.length === 0) return null;
  const bounded = appendOmissionNote(lines, omittedCount, budget, 'check context');
  return `${header}\n${bounded.join('\n')}\n\n${footer}`;
}

/**
 * Renders enabled check rules as a Markdown skill document (`SKILL.md`) that
 * skill-aware agents can load. Returns null when no enabled rule is actionable.
 */
export function renderCheckSkill(
  rules: readonly CheckRule[],
  options: RenderCheckContextOptions = {},
): string | null {
  const maxChars = options.maxChars ?? CHECK_CONTEXT_MAX_CHARS;
  const frontmatter = [
    '---',
    'name: provon-checks',
    'description: Project check rules to apply to the current task before finishing.',
    '---',
    '',
    '# Project check rules',
    '',
  ].join('\n');
  const footer = `\n\n${CHECK_CONTEXT_FOOTER}`;
  const budget = Math.max(200, maxChars - frontmatter.length - footer.length);
  const { lines, omittedCount } = renderBody(rules, budget);
  if (lines.length === 0) return null;
  const bounded = appendOmissionNote(lines, omittedCount, budget, 'skill');
  return `${frontmatter}${bounded.join('\n')}${footer}`;
}
