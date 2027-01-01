import {
  type Guide,
  type GuideConfiguration,
  type DocsStructureConfiguration,
  type DocsTerminologyConfiguration,
  type FileNamingConfiguration,
  type RequiredFilesConfiguration,
  type UiVisualConfiguration,
} from './definitions.js';

/**
 * Renders enabled guides as agent-facing instructions.
 *
 * Provon does not evaluate work itself: guides are delivered as session
 * context (or as a skill document) and the agent decides which guides apply to
 * its current task and checks its own work against them. Both the
 * session-context and skill renderers share one bounded budget and one
 * instruction vocabulary so every host sees the same standards.
 */

export const GUIDES_CONTEXT_MAX_CHARS = 6_000;
export const GUIDES_CONTEXT_HEADER = 'Guides (apply the guides that fit your current task):';
export const GUIDES_CONTEXT_FOOTER =
  'Before finishing, check your work against the guides that apply to this task. Skip guides that do not apply.';

export interface RenderGuidesContextOptions {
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

function renderConfiguration(configuration: GuideConfiguration): string | null {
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
    case 'custom': {
      const instruction = configuration.instruction.trim();
      if (!instruction) return null;
      const include = configuration.include.length
        ? `Applies to files matching ${quoteList(configuration.include)}`
        : 'Applies to the current task';
      const exclude = configuration.exclude.length
        ? `, excluding ${quoteList(configuration.exclude)}`
        : '';
      return `${include}${exclude}. ${instruction}`;
    }
  }
}

/** Renders one enabled guide as an instruction line, or null when it is a no-op. */
export function renderGuideInstruction(guide: Guide): string | null {
  if (guide.status !== 'enabled') return null;
  const body = renderConfiguration(guide.configuration);
  if (!body) return null;
  return `- ${guide.name} (${guide.key}): ${body}`;
}

function renderBody(
  guides: readonly Guide[],
  maxChars: number,
): {
  lines: string[];
  omittedCount: number;
} {
  const lines: string[] = [];
  let omitted = 0;
  let used = 0;
  for (const guide of guides) {
    const line = renderGuideInstruction(guide);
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
  const note = `… ${omittedCount} more guide${omittedCount === 1 ? '' : 's'} omitted because the ${noun} reached its ${maxChars}-character limit.`;
  const next = [...lines];
  while (next.length > 0 && next.join('\n').length + note.length + 1 > maxChars) {
    next.pop();
  }
  next.push(note);
  return next;
}

/**
 * Renders enabled guides as one bounded session-context block. Returns null
 * when no enabled guide has actionable criteria.
 */
export function renderGuidesContext(
  guides: readonly Guide[],
  options: RenderGuidesContextOptions = {},
): string | null {
  const maxChars = options.maxChars ?? GUIDES_CONTEXT_MAX_CHARS;
  const header = GUIDES_CONTEXT_HEADER;
  const footer = GUIDES_CONTEXT_FOOTER;
  const budget = Math.max(200, maxChars - header.length - footer.length - 4);
  const { lines, omittedCount } = renderBody(guides, budget);
  if (lines.length === 0) return null;
  const bounded = appendOmissionNote(lines, omittedCount, budget, 'guide context');
  return `${header}\n${bounded.join('\n')}\n\n${footer}`;
}

/**
 * Renders enabled guides as a Markdown skill document (`SKILL.md`) that
 * skill-aware agents can load. Returns null when no enabled guide is actionable.
 */
export function renderGuideSkill(
  guides: readonly Guide[],
  options: RenderGuidesContextOptions = {},
): string | null {
  const maxChars = options.maxChars ?? GUIDES_CONTEXT_MAX_CHARS;
  const frontmatter = [
    '---',
    'name: provon-guides',
    'description: Guides to apply to the current task before finishing.',
    '---',
    '',
    '# Guides',
    '',
  ].join('\n');
  const footer = `\n\n${GUIDES_CONTEXT_FOOTER}`;
  const budget = Math.max(200, maxChars - frontmatter.length - footer.length);
  const { lines, omittedCount } = renderBody(guides, budget);
  if (lines.length === 0) return null;
  const bounded = appendOmissionNote(lines, omittedCount, budget, 'skill');
  return `${frontmatter}${bounded.join('\n')}${footer}`;
}
