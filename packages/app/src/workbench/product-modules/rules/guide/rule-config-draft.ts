/**
 * Per-guide draft state for the guides editor.
 *
 * The Rules panel owns one editor for every guide and batches changes into a
 * debounced save. These pure helpers build the draft from a persisted guide,
 * validate editable fields, detect unsaved changes, and reconstruct the full
 * configuration payload the API expects.
 */
import type { Guide, GuideConfiguration, NamingConvention } from '@provon/guides/definitions';

export interface TerminologyDraftRow {
  prefer: string;
  avoidText: string;
}

export interface RequiredFileDraftRow {
  pattern: string;
  nonEmpty: boolean;
}

export interface RuleConfigDraft {
  includeText: string;
  excludeText: string;
  convention: NamingConvention;
  regex: string;
  requiredFiles: RequiredFileDraftRow[];
  terms: TerminologyDraftRow[];
  caseSensitive: boolean;
  requiredHeadingsText: string;
  rubric: string;
  title: string;
  instruction: string;
}

export interface RuleConfigDraftErrors {
  regex?: string;
  terms?: string;
  requiredFiles?: string;
  title?: string;
  instruction?: string;
}

export interface RuleEditorState {
  enabled: boolean;
  draft: RuleConfigDraft;
}

function splitLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function splitTerms(text: string): string[] {
  return text
    .split(',')
    .map((term) => term.trim())
    .filter(Boolean);
}

export function createRuleConfigDraft(guide: Guide): RuleConfigDraft {
  const draft: RuleConfigDraft = {
    includeText: '',
    excludeText: '',
    convention: 'kebab-case',
    regex: '',
    requiredFiles: [],
    terms: [],
    caseSensitive: false,
    requiredHeadingsText: '',
    rubric: '',
    title: '',
    instruction: '',
  };
  switch (guide.configuration.key) {
    case 'file-naming':
      draft.includeText = guide.configuration.include.join('\n');
      draft.excludeText = guide.configuration.exclude.join('\n');
      draft.convention = guide.configuration.convention;
      draft.regex = guide.configuration.regex ?? '';
      break;
    case 'required-files':
      draft.requiredFiles = guide.configuration.files.map((file) => ({
        pattern: file.pattern,
        nonEmpty: file.nonEmpty,
      }));
      break;
    case 'docs-terminology':
      draft.includeText = guide.configuration.include.join('\n');
      draft.terms = guide.configuration.terms.map((entry) => ({
        prefer: entry.prefer,
        avoidText: entry.avoid.join(', '),
      }));
      draft.caseSensitive = guide.configuration.caseSensitive;
      break;
    case 'docs-structure':
      draft.includeText = guide.configuration.include.join('\n');
      draft.requiredHeadingsText = guide.configuration.requiredHeadings.join('\n');
      break;
    case 'ui-visual':
      draft.includeText = guide.configuration.include.join('\n');
      draft.rubric = guide.configuration.rubric;
      break;
    case 'custom':
      draft.title = guide.configuration.title;
      draft.instruction = guide.configuration.instruction;
      draft.includeText = guide.configuration.include.join('\n');
      draft.excludeText = guide.configuration.exclude.join('\n');
      break;
  }
  return draft;
}

export function createRuleEditor(guide: Guide): RuleEditorState {
  return { enabled: guide.status === 'enabled', draft: createRuleConfigDraft(guide) };
}

export function createRuleEditors(guides: readonly Guide[]): Record<string, RuleEditorState> {
  return Object.fromEntries(guides.map((guide) => [guide.id, createRuleEditor(guide)]));
}

export function validateRuleConfigDraft(
  guide: Guide,
  draft: RuleConfigDraft,
): RuleConfigDraftErrors {
  const errors: RuleConfigDraftErrors = {};
  if (guide.key === 'file-naming' && draft.convention === 'regex') {
    const regex = draft.regex.trim();
    if (!regex) {
      errors.regex = 'Enter a regular expression.';
    } else {
      try {
        new RegExp(regex);
      } catch {
        errors.regex = 'Enter a valid regular expression.';
      }
    }
  }
  if (guide.key === 'required-files') {
    if (draft.requiredFiles.some((entry) => !entry.pattern.trim())) {
      errors.requiredFiles = 'Every required file needs a pattern.';
    }
  }
  if (guide.key === 'docs-terminology') {
    if (
      draft.terms.some((entry) => !entry.prefer.trim() || splitTerms(entry.avoidText).length === 0)
    ) {
      errors.terms = 'Every term needs a preferred term and at least one avoided term.';
    }
  }
  if (guide.key === 'custom') {
    if (!draft.title.trim()) errors.title = 'Enter a guide title.';
    if (!draft.instruction.trim()) errors.instruction = 'Enter guide instructions.';
  }
  return errors;
}

export function draftToConfiguration(guide: Guide, draft: RuleConfigDraft): GuideConfiguration {
  switch (guide.key) {
    case 'file-naming':
      return {
        key: 'file-naming',
        include: splitLines(draft.includeText),
        exclude: splitLines(draft.excludeText),
        convention: draft.convention,
        regex: draft.convention === 'regex' ? draft.regex.trim() : draft.regex.trim() || null,
      };
    case 'required-files':
      return {
        key: 'required-files',
        files: draft.requiredFiles
          .map((entry) => ({ pattern: entry.pattern.trim(), nonEmpty: entry.nonEmpty }))
          .filter((entry) => entry.pattern.length > 0),
      };
    case 'docs-terminology':
      return {
        key: 'docs-terminology',
        include: splitLines(draft.includeText),
        terms: draft.terms
          .map((entry) => ({
            prefer: entry.prefer.trim(),
            avoid: splitTerms(entry.avoidText),
          }))
          .filter((entry) => entry.prefer.length > 0 && entry.avoid.length > 0),
        caseSensitive: draft.caseSensitive,
      };
    case 'docs-structure':
      return {
        key: 'docs-structure',
        include: splitLines(draft.includeText),
        requiredHeadings: splitLines(draft.requiredHeadingsText),
      };
    case 'ui-visual':
      return {
        key: 'ui-visual',
        include: splitLines(draft.includeText),
        rubric: draft.rubric.trim(),
      };
    case 'custom':
      return {
        key: 'custom',
        title: draft.title.trim(),
        instruction: draft.instruction.trim(),
        include: splitLines(draft.includeText),
        exclude: splitLines(draft.excludeText),
      };
  }
}

export function isRuleConfigDraftDirty(guide: Guide, draft: RuleConfigDraft): boolean {
  return JSON.stringify(draftToConfiguration(guide, draft)) !== JSON.stringify(guide.configuration);
}

export function isRuleEditorDirty(guide: Guide, editor: RuleEditorState): boolean {
  if (editor.enabled !== (guide.status === 'enabled')) return true;
  if (Object.keys(validateRuleConfigDraft(guide, editor.draft)).length > 0) return true;
  return isRuleConfigDraftDirty(guide, editor.draft);
}
