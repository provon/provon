/**
 * Per-rule draft state for the check rules editor.
 *
 * The Rules panel owns one editor for every check rule and batches changes
 * into a debounced save. These pure helpers build the draft from a persisted
 * rule, validate editable fields, detect unsaved changes, and reconstruct the
 * full configuration payload the API expects.
 */
import type {
  CheckRule,
  CheckRuleConfiguration,
  NamingConvention,
} from '@provon/checks/rules/definitions';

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
}

export interface RuleConfigDraftErrors {
  regex?: string;
  terms?: string;
  requiredFiles?: string;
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

export function createRuleConfigDraft(rule: CheckRule): RuleConfigDraft {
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
  };
  switch (rule.configuration.key) {
    case 'file-naming':
      draft.includeText = rule.configuration.include.join('\n');
      draft.excludeText = rule.configuration.exclude.join('\n');
      draft.convention = rule.configuration.convention;
      draft.regex = rule.configuration.regex ?? '';
      break;
    case 'required-files':
      draft.requiredFiles = rule.configuration.files.map((file) => ({
        pattern: file.pattern,
        nonEmpty: file.nonEmpty,
      }));
      break;
    case 'docs-terminology':
      draft.includeText = rule.configuration.include.join('\n');
      draft.terms = rule.configuration.terms.map((entry) => ({
        prefer: entry.prefer,
        avoidText: entry.avoid.join(', '),
      }));
      draft.caseSensitive = rule.configuration.caseSensitive;
      break;
    case 'docs-structure':
      draft.includeText = rule.configuration.include.join('\n');
      draft.requiredHeadingsText = rule.configuration.requiredHeadings.join('\n');
      break;
    case 'ui-visual':
      draft.includeText = rule.configuration.include.join('\n');
      draft.rubric = rule.configuration.rubric;
      break;
  }
  return draft;
}

export function createRuleEditor(rule: CheckRule): RuleEditorState {
  return { enabled: rule.status === 'enabled', draft: createRuleConfigDraft(rule) };
}

export function createRuleEditors(rules: readonly CheckRule[]): Record<string, RuleEditorState> {
  return Object.fromEntries(rules.map((rule) => [rule.id, createRuleEditor(rule)]));
}

export function validateRuleConfigDraft(
  rule: CheckRule,
  draft: RuleConfigDraft,
): RuleConfigDraftErrors {
  const errors: RuleConfigDraftErrors = {};
  if (rule.key === 'file-naming' && draft.convention === 'regex') {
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
  if (rule.key === 'required-files') {
    if (draft.requiredFiles.some((entry) => !entry.pattern.trim())) {
      errors.requiredFiles = 'Every required file needs a pattern.';
    }
  }
  if (rule.key === 'docs-terminology') {
    if (
      draft.terms.some((entry) => !entry.prefer.trim() || splitTerms(entry.avoidText).length === 0)
    ) {
      errors.terms = 'Every term needs a preferred term and at least one avoided term.';
    }
  }
  return errors;
}

export function draftToConfiguration(
  rule: CheckRule,
  draft: RuleConfigDraft,
): CheckRuleConfiguration {
  switch (rule.key) {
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
  }
}

export function isRuleConfigDraftDirty(rule: CheckRule, draft: RuleConfigDraft): boolean {
  return JSON.stringify(draftToConfiguration(rule, draft)) !== JSON.stringify(rule.configuration);
}

export function isRuleEditorDirty(rule: CheckRule, editor: RuleEditorState): boolean {
  if (editor.enabled !== (rule.status === 'enabled')) return true;
  if (Object.keys(validateRuleConfigDraft(rule, editor.draft)).length > 0) return true;
  return isRuleConfigDraftDirty(rule, editor.draft);
}
