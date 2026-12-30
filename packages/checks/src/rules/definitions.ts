import { hashChecksId } from '../identities/derived.js';

export const CHECK_RULE_KEYS = [
  'file-naming',
  'required-files',
  'docs-terminology',
  'docs-structure',
  'ui-visual',
] as const;

export type CheckRuleKey = (typeof CHECK_RULE_KEYS)[number];
export type CheckRuleStatus = 'enabled' | 'disabled';

export const NAMING_CONVENTIONS = [
  'kebab-case',
  'snake-case',
  'camel-case',
  'pascal-case',
  'regex',
] as const;
export type NamingConvention = (typeof NAMING_CONVENTIONS)[number];

export interface FileNamingConfiguration {
  key: 'file-naming';
  include: string[];
  exclude: string[];
  convention: NamingConvention;
  /** Regular expression used when `convention` is `regex`. */
  regex: string | null;
}

export interface RequiredFileEntry {
  /** Exact relative path or glob pattern. */
  pattern: string;
  nonEmpty: boolean;
}

export interface RequiredFilesConfiguration {
  key: 'required-files';
  files: RequiredFileEntry[];
}

export interface TerminologyEntry {
  prefer: string;
  avoid: string[];
}

export interface DocsTerminologyConfiguration {
  key: 'docs-terminology';
  include: string[];
  terms: TerminologyEntry[];
  caseSensitive: boolean;
}

export interface DocsStructureConfiguration {
  key: 'docs-structure';
  include: string[];
  requiredHeadings: string[];
}

export interface UiVisualConfiguration {
  key: 'ui-visual';
  include: string[];
  rubric: string;
}

export type CheckRuleConfiguration =
  | FileNamingConfiguration
  | RequiredFilesConfiguration
  | DocsTerminologyConfiguration
  | DocsStructureConfiguration
  | UiVisualConfiguration;

export interface CheckRule {
  id: string;
  key: CheckRuleKey;
  name: string;
  description: string;
  status: CheckRuleStatus;
  configuration: CheckRuleConfiguration;
}

export interface BuiltinCheckRuleDefinition {
  key: CheckRuleKey;
  name: string;
  description: string;
  defaultConfiguration: CheckRuleConfiguration;
}

export class CheckRuleConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CheckRuleConfigurationError';
  }
}

const MAX_GLOBS = 50;
const MAX_GLOB_LENGTH = 200;
const MAX_TERMS = 50;
const MAX_TERM_LENGTH = 120;
const MAX_HEADINGS = 50;
const MAX_HEADING_LENGTH = 200;
const MAX_RUBRIC_LENGTH = 2000;

const DEFAULT_INCLUDE_DOCS = ['**/*.md', '**/*.mdx'];

export const BUILTIN_CHECK_RULES: readonly BuiltinCheckRuleDefinition[] = [
  {
    key: 'file-naming',
    name: 'Code file naming',
    description: 'Check that source file names follow the naming convention.',
    defaultConfiguration: {
      key: 'file-naming',
      include: ['src/**/*.{ts,tsx,js,jsx,svelte}'],
      exclude: ['**/*.test.*', '**/__fixtures__/**', '**/__mocks__/**'],
      convention: 'kebab-case',
      regex: null,
    },
  },
  {
    key: 'required-files',
    name: 'Required files',
    description: 'Check that the deliverable contains the files a delivery must include.',
    defaultConfiguration: {
      key: 'required-files',
      files: [],
    },
  },
  {
    key: 'docs-terminology',
    name: 'Documentation terms',
    description: 'Check that documents use preferred terminology and avoid retired terms.',
    defaultConfiguration: {
      key: 'docs-terminology',
      include: [...DEFAULT_INCLUDE_DOCS],
      terms: [],
      caseSensitive: false,
    },
  },
  {
    key: 'docs-structure',
    name: 'Documentation structure',
    description: 'Check that documents contain the headings a delivery must include.',
    defaultConfiguration: {
      key: 'docs-structure',
      include: [...DEFAULT_INCLUDE_DOCS],
      requiredHeadings: [],
    },
  },
  {
    key: 'ui-visual',
    name: 'UI visual review',
    description: 'Review a page deliverable against a visual rubric.',
    defaultConfiguration: {
      key: 'ui-visual',
      include: ['**/*.html', '**/*.md', '**/*.txt'],
      rubric: '',
    },
  },
];

const RULE_DEFINITIONS = new Map(BUILTIN_CHECK_RULES.map((rule) => [rule.key, rule]));

export function checkRuleDefinition(key: CheckRuleKey): BuiltinCheckRuleDefinition {
  const definition = RULE_DEFINITIONS.get(key);
  if (!definition) throw new Error(`Unknown check rule definition: ${key}`);
  return definition;
}

export function isCheckRuleKey(value: unknown): value is CheckRuleKey {
  return typeof value === 'string' && (CHECK_RULE_KEYS as readonly string[]).includes(value);
}

export function hashBuiltinCheckRuleId(projectId: string, key: CheckRuleKey): string {
  return hashChecksId('ckrl', [projectId, 'builtin', key]);
}

function cloneConfiguration<T extends CheckRuleConfiguration>(configuration: T): T {
  return structuredClone(configuration);
}

export function defaultCheckRuleConfiguration(key: CheckRuleKey): CheckRuleConfiguration {
  return cloneConfiguration(checkRuleDefinition(key).defaultConfiguration);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStringList(
  value: unknown,
  fallback: readonly string[],
  field: string,
  maxItems: number,
  maxLength: number,
): string[] {
  if (value === undefined) return [...fallback];
  if (!Array.isArray(value)) {
    throw new CheckRuleConfigurationError(`${field} must be an array of strings.`);
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string') {
      throw new CheckRuleConfigurationError(`${field} must be an array of strings.`);
    }
    const trimmed = entry.trim();
    if (!trimmed) continue;
    if (trimmed.length > maxLength) {
      throw new CheckRuleConfigurationError(
        `${field} entries must be at most ${maxLength} characters.`,
      );
    }
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length > maxItems) {
      throw new CheckRuleConfigurationError(`${field} allows at most ${maxItems} entries.`);
    }
  }
  return result;
}

function readNullableString(
  value: unknown,
  fallback: string | null,
  field: string,
  maxLength: number,
): string | null {
  if (value === undefined) return fallback;
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new CheckRuleConfigurationError(`${field} must be a string or null.`);
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) {
    throw new CheckRuleConfigurationError(`${field} must be at most ${maxLength} characters.`);
  }
  return trimmed;
}

function readRegex(value: unknown, fallback: string | null): string | null {
  const regex = readNullableString(value, fallback, 'regex', 500);
  if (regex !== null) {
    try {
      new RegExp(regex);
    } catch {
      throw new CheckRuleConfigurationError(`Invalid regular expression: ${regex}`);
    }
  }
  return regex;
}

function readRequiredFiles(value: unknown): RequiredFileEntry[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new CheckRuleConfigurationError('files must be an array.');
  }
  if (value.length > MAX_GLOBS) {
    throw new CheckRuleConfigurationError(`files allows at most ${MAX_GLOBS} entries.`);
  }
  const entries: RequiredFileEntry[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!isRecord(raw)) {
      throw new CheckRuleConfigurationError('Each required file entry must be an object.');
    }
    const pattern = typeof raw['pattern'] === 'string' ? raw['pattern'].trim() : '';
    if (!pattern) {
      throw new CheckRuleConfigurationError('Each required file needs a non-empty pattern.');
    }
    if (pattern.length > MAX_GLOB_LENGTH) {
      throw new CheckRuleConfigurationError(
        `Required file patterns must be at most ${MAX_GLOB_LENGTH} characters.`,
      );
    }
    const nonEmpty = raw['nonEmpty'];
    if (nonEmpty !== undefined && typeof nonEmpty !== 'boolean') {
      throw new CheckRuleConfigurationError('nonEmpty must be a boolean.');
    }
    if (seen.has(pattern)) continue;
    seen.add(pattern);
    entries.push({ pattern, nonEmpty: nonEmpty === true });
  }
  return entries;
}

function readTerminology(value: unknown): TerminologyEntry[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new CheckRuleConfigurationError('terms must be an array.');
  }
  if (value.length > MAX_TERMS) {
    throw new CheckRuleConfigurationError(`terms allows at most ${MAX_TERMS} entries.`);
  }
  const entries: TerminologyEntry[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!isRecord(raw)) {
      throw new CheckRuleConfigurationError('Each terminology entry must be an object.');
    }
    const prefer = typeof raw['prefer'] === 'string' ? raw['prefer'].trim() : '';
    if (!prefer) {
      throw new CheckRuleConfigurationError('Each terminology entry needs a preferred term.');
    }
    if (prefer.length > MAX_TERM_LENGTH) {
      throw new CheckRuleConfigurationError(
        `Terminology entries must be at most ${MAX_TERM_LENGTH} characters.`,
      );
    }
    const avoid = readStringList(raw['avoid'], [], 'avoid', MAX_TERMS, MAX_TERM_LENGTH);
    if (avoid.length === 0) {
      throw new CheckRuleConfigurationError(
        `Terminology entry "${prefer}" needs at least one avoided term.`,
      );
    }
    const identity = `${prefer.toLocaleLowerCase()}\u0000${avoid
      .map((term) => term.toLocaleLowerCase())
      .join('\u0000')}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    entries.push({ prefer, avoid });
  }
  return entries;
}

/**
 * Merges untrusted configuration input over the built-in defaults for `key`
 * and validates every field. Unknown keys are ignored; invalid values throw
 * {@link CheckRuleConfigurationError} so the HTTP boundary can answer 400.
 */
export function normalizeCheckRuleConfiguration(
  key: CheckRuleKey,
  raw: unknown,
): CheckRuleConfiguration {
  const definition = checkRuleDefinition(key);
  const defaults = definition.defaultConfiguration;
  const input: Record<string, unknown> = raw === undefined ? {} : isRecord(raw) ? raw : {};
  if (raw !== undefined && !isRecord(raw)) {
    throw new CheckRuleConfigurationError('configuration must be an object.');
  }

  switch (key) {
    case 'file-naming': {
      const base = defaults as FileNamingConfiguration;
      const conventionValue = input['convention'];
      const convention: NamingConvention =
        conventionValue === undefined
          ? base.convention
          : typeof conventionValue === 'string' &&
              (NAMING_CONVENTIONS as readonly string[]).includes(conventionValue)
            ? (conventionValue as NamingConvention)
            : (() => {
                throw new CheckRuleConfigurationError(
                  `Unsupported naming convention: ${String(conventionValue)}`,
                );
              })();
      const regex = readRegex(input['regex'], base.regex);
      if (convention === 'regex' && regex === null) {
        throw new CheckRuleConfigurationError('The regex convention needs a regex pattern.');
      }
      return {
        key,
        include: readStringList(
          input['include'],
          base.include,
          'include',
          MAX_GLOBS,
          MAX_GLOB_LENGTH,
        ),
        exclude: readStringList(
          input['exclude'],
          base.exclude,
          'exclude',
          MAX_GLOBS,
          MAX_GLOB_LENGTH,
        ),
        convention,
        regex,
      };
    }
    case 'required-files': {
      const base = defaults as RequiredFilesConfiguration;
      return {
        key,
        files: input['files'] === undefined ? [...base.files] : readRequiredFiles(input['files']),
      };
    }
    case 'docs-terminology': {
      const base = defaults as DocsTerminologyConfiguration;
      const caseSensitive = input['caseSensitive'];
      if (caseSensitive !== undefined && typeof caseSensitive !== 'boolean') {
        throw new CheckRuleConfigurationError('caseSensitive must be a boolean.');
      }
      return {
        key,
        include: readStringList(
          input['include'],
          base.include,
          'include',
          MAX_GLOBS,
          MAX_GLOB_LENGTH,
        ),
        terms: input['terms'] === undefined ? [...base.terms] : readTerminology(input['terms']),
        caseSensitive: caseSensitive ?? base.caseSensitive,
      };
    }
    case 'docs-structure': {
      const base = defaults as DocsStructureConfiguration;
      return {
        key,
        include: readStringList(
          input['include'],
          base.include,
          'include',
          MAX_GLOBS,
          MAX_GLOB_LENGTH,
        ),
        requiredHeadings:
          input['requiredHeadings'] === undefined
            ? [...base.requiredHeadings]
            : readStringList(
                input['requiredHeadings'],
                base.requiredHeadings,
                'requiredHeadings',
                MAX_HEADINGS,
                MAX_HEADING_LENGTH,
              ),
      };
    }
    case 'ui-visual': {
      const base = defaults as UiVisualConfiguration;
      const rubricValue = input['rubric'];
      if (rubricValue !== undefined && typeof rubricValue !== 'string') {
        throw new CheckRuleConfigurationError('rubric must be a string.');
      }
      const rubric = (rubricValue ?? base.rubric).trim();
      if (rubric.length > MAX_RUBRIC_LENGTH) {
        throw new CheckRuleConfigurationError(
          `rubric must be at most ${MAX_RUBRIC_LENGTH} characters.`,
        );
      }
      return {
        key,
        include: readStringList(
          input['include'],
          base.include,
          'include',
          MAX_GLOBS,
          MAX_GLOB_LENGTH,
        ),
        rubric,
      };
    }
  }
}
