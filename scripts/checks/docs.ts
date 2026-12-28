import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { repositoryRoot } from '../tooling/repository.js';

const docsRoot = resolve(repositoryRoot, 'docs');
// Published documentation sections: each requires an index.md landing page and
// every Markdown file inside must be indexed by llms.txt.
const documentationSections = new Set([
  'api',
  'checks',
  'cli',
  'connect',
  'findings',
  'get-started',
  'guardrails',
  'memory',
  'self-hosting',
  'tasks',
  'tracing',
]);
// Supporting directories hold material that is not part of the published docs
// set: upgrades/ stores per-release notes linked from GitHub Releases plus an
// agent-facing AGENTS.md directory guide, and has no index.md landing page.
const supportingDirectories = new Set(['upgrades', 'proposals']);
const recognizedDirectories = new Set([...documentationSections, ...supportingDirectories]);
const allowedRootFiles = new Set(['README.md', 'llms.txt']);
const violations: string[] = [];

for (const entry of readdirSync(docsRoot, { withFileTypes: true })) {
  if (entry.name === '.DS_Store') continue; // macOS metadata is ignored, not documentation.
  if (entry.isDirectory() && !recognizedDirectories.has(entry.name)) {
    violations.push(`docs/${entry.name}/ is not a recognized documentation section`);
  }
  if (entry.isFile() && !allowedRootFiles.has(entry.name)) {
    violations.push(`docs/${entry.name} must live in a topic directory`);
  }
}

for (const section of documentationSections) {
  if (!existsSync(join(docsRoot, section, 'index.md'))) {
    violations.push(`docs/${section}/index.md is missing`);
  }
}

const markdownFiles = listFiles(docsRoot).filter((file) => file.endsWith('.md'));
const checkedFiles = [
  resolve(repositoryRoot, 'README.md'),
  ...markdownFiles,
  join(docsRoot, 'llms.txt'),
];

for (const file of checkedFiles) {
  const content = readFileSync(file, 'utf8');
  if (file.startsWith(docsRoot) && file.endsWith('.md')) {
    const headings = content.replace(/```[\s\S]*?```/g, '').match(/^# .+$/gm) ?? [];
    if (headings.length !== 1) {
      violations.push(`${displayPath(file)} must contain exactly one level-one heading`);
    }
  }

  for (const match of content.matchAll(/!?\[[^\]]*]\(([^)]+)\)/g)) {
    const rawTarget = match[1]!.trim().split(/\s+/)[0]!;
    const target = rawTarget.split('#')[0]!;
    if (!target || /^(?:https?:|mailto:|data:)/.test(target)) continue;
    const resolvedTarget = resolve(dirname(file), target);
    if (!existsSync(resolvedTarget)) {
      violations.push(`${displayPath(file)} links to missing ${target}`);
    }
  }
}

const llmsText = readFileSync(join(docsRoot, 'llms.txt'), 'utf8');
for (const file of markdownFiles) {
  const relativePath = posixPath(relative(docsRoot, file));
  if (relativePath === 'README.md') continue;
  // AGENTS.md files are agent-facing directory guides, not published docs.
  if (relativePath.split('/').at(-1) === 'AGENTS.md') continue;
  // Supporting directories (e.g. per-release upgrade notes) are linked from
  // release notes rather than from the llms.txt documentation index.
  const [topLevelDirectory] = relativePath.split('/');
  if (topLevelDirectory && supportingDirectories.has(topLevelDirectory)) continue;
  if (!llmsText.includes(`./${relativePath}`)) {
    violations.push(`docs/llms.txt does not list ./${relativePath}`);
  }
}

if (violations.length > 0) {
  console.error('Documentation check failed:');
  for (const violation of violations) console.error(`- ${violation}`);
  process.exitCode = 1;
} else {
  console.log(`Documentation check passed for ${markdownFiles.length} Markdown files.`);
}

function listFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = join(directory, entry.name);
    return entry.isDirectory() ? listFiles(file) : [file];
  });
}

function displayPath(file: string): string {
  return posixPath(relative(repositoryRoot, file));
}

function posixPath(file: string): string {
  return sep === '/' ? file : file.split(sep).join('/');
}
