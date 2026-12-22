import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { listFiles } from '../tooling/files.js';
import ts from 'typescript';
import { isTestSource } from '../tooling/test-boundaries.js';
import { repositoryRoot } from '../tooling/repository.js';

/**
 * Verifies that every declared `@provon/*` dependency is actually imported, and
 * that every imported one is declared.
 *
 * Both halves are load-bearing, and neither was covered before.
 *
 * An undeclared-but-imported dependency is caught by `tsc` eventually, but only
 * once the import exists; it fails late and confusingly, usually as a stale
 * `dist` resolution rather than a missing dependency.
 *
 * An unused-but-declared dependency fails nothing at all, which is why ten of
 * them accumulated. They are not harmless: a workspace dependency is also a
 * `tsc -b` project reference and a pnpm graph edge, so it slows builds, and it
 * misrepresents the architecture. A package can declare a dependency its own
 * documented boundary forbids without importing a single symbol from it. Read as
 * documentation, the manifest then claims a violation that the code never committed.
 *
 * Package roles are stated in AGENTS.md; this checks that the manifests do not
 * contradict them.
 */
interface Manifest {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

const PROVON_SCOPE = '@provon/';

/**
 * Collects the `@provon/*` package roots a source file really imports.
 *
 * A TypeScript AST is used instead of text regular expressions: a regex cannot
 * tell a backtick inside a regex character class from a template delimiter,
 * and prose in comments/template literals must not count as a module edge.
 * Subpath imports (`@provon/gateway/providers/keys`) are normalized to their
 * package root (`@provon/gateway`), matching manifest names. Svelte components
 * are parsed from their `<script>` blocks only, since imports cannot live in
 * markup.
 */
export function extractProvonImports(source: string, fileName: string): Set<string> {
  const code = /\.svelte$/i.test(fileName) ? extractSvelteScript(source) : source;
  const sourceFile = ts.createSourceFile(
    fileName,
    code,
    ts.ScriptTarget.Latest,
    true,
    resolveScriptKind(fileName),
  );
  const imported = new Set<string>();

  const addSpecifier = (specifier: string | undefined): void => {
    if (!specifier?.startsWith(PROVON_SCOPE)) return;
    const packageName = specifier.slice(PROVON_SCOPE.length).split('/')[0];
    if (packageName) imported.add(`${PROVON_SCOPE}${packageName}`);
  };

  const visit = (node: ts.Node): void => {
    if (
      ts.isImportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      addSpecifier(node.moduleSpecifier.text);
    }
    if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      addSpecifier(node.moduleSpecifier.text);
    }
    if (ts.isCallExpression(node) && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
      const expression = node.expression;
      if (expression.kind === ts.SyntaxKind.ImportKeyword) {
        addSpecifier(node.arguments[0].text);
      } else if (ts.isIdentifier(expression) && expression.text === 'require') {
        addSpecifier(node.arguments[0].text);
      } else if (
        ts.isPropertyAccessExpression(expression) &&
        expression.name.text === 'resolve' &&
        ts.isMetaProperty(expression.expression) &&
        expression.expression.keywordToken === ts.SyntaxKind.ImportKeyword
      ) {
        addSpecifier(node.arguments[0].text);
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return imported;
}

function extractSvelteScript(source: string): string {
  const blocks: string[] = [];
  const scriptTag = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  for (const match of source.matchAll(scriptTag)) {
    blocks.push(match[1] ?? '');
  }
  return blocks.join('\n');
}

function resolveScriptKind(fileName: string): ts.ScriptKind {
  if (/\.tsx$/i.test(fileName)) return ts.ScriptKind.TSX;
  if (/\.jsx$/i.test(fileName)) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/i.test(fileName)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function main(): void {
  const workspaceRoots = ['packages', 'services'];
  const sourceExtensions = ['.ts', '.tsx', '.svelte', '.js', '.mjs'];
  const violations: string[] = [];

  const packageDirectories: string[] = [];
  for (const root of workspaceRoots) {
    const rootPath = path.join(repositoryRoot, root);
    for (const file of listFiles(rootPath, { extensions: ['.json'] })) {
      if (path.basename(file) !== 'package.json') continue;
      // Only a workspace member's own manifest, not nested fixtures or dist copies.
      if (path.dirname(path.dirname(file)) !== rootPath) continue;
      packageDirectories.push(path.dirname(file));
    }
  }
  packageDirectories.push(path.join(repositoryRoot, 'cli'));
  packageDirectories.push(path.join(repositoryRoot, 'mcp'));
  packageDirectories.push(path.join(repositoryRoot, 'dsh'));
  packageDirectories.push(path.join(repositoryRoot, 'desktop'));

  for (const directory of packageDirectories) {
    const manifestPath = path.join(directory, 'package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;
    const own = manifest.name;
    const declared = new Set(
      [
        ...Object.keys(manifest.dependencies ?? {}),
        ...Object.keys(manifest.devDependencies ?? {}),
      ].filter((name) => name.startsWith('@provon/')),
    );

    const imported = new Set<string>();
    for (const file of listFiles(directory, {
      extensions: sourceExtensions,
      excludeDirectory: (candidate) =>
        ['node_modules', 'dist', 'build', '.svelte-kit', '.wrangler', 'coverage'].includes(
          path.basename(candidate),
        ),
    })) {
      const contents = readFileSync(file, 'utf8');
      // Only real module edges count. The AST ignores prose in comments and in
      // template-literal code samples (onboarding snippets, docs examples),
      // and is immune to backticks inside regex literals.
      for (const specifier of extractProvonImports(contents, file)) imported.add(specifier);
    }

    const location = path.relative(repositoryRoot, manifestPath);
    for (const dependency of declared) {
      if (dependency === own) continue;
      if (!imported.has(dependency)) {
        violations.push(`${location} declares ${dependency} but never imports it`);
      }
    }
    for (const dependency of imported) {
      if (dependency === own) continue;
      if (!declared.has(dependency)) {
        violations.push(`${location} imports ${dependency} without declaring it`);
      }
    }
  }

  /**
   * Test-only sources must not enter a production build.
   *
   * Classification lives in `scripts/tooling/test-boundaries.ts` (`isTestSource`):
   * `*.test`/`*.spec` files and the `__tests__`, `__fixtures__`, `__mocks__`, and
   * `test` directories. The check reads the real tsconfig program (`fileNames`)
   * and compiled output rather than trusting a hand-maintained exclude glob.
   */
  for (const directory of packageDirectories) {
    const sourceRoot = path.join(directory, 'src');
    if (!existsSync(sourceRoot)) continue;
    const configPath = path.join(directory, 'tsconfig.json');
    const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
    if (configFile.error) {
      violations.push(`${path.relative(repositoryRoot, configPath)} cannot be read`);
    } else {
      const config = ts.parseJsonConfigFileContent(configFile.config, ts.sys, directory);
      for (const file of config.options.noEmit ? [] : config.fileNames) {
        if (isTestSource(file)) {
          violations.push(
            `${path.relative(repositoryRoot, file)} is included in a production build`,
          );
        }
      }
      const outDir = config.options.outDir;
      if (outDir && existsSync(outDir)) {
        for (const file of listFiles(outDir, { extensions: ['.js', '.mjs', '.cjs'] })) {
          if (isTestSource(file)) {
            violations.push(
              `${path.relative(repositoryRoot, file)} is test-only code in production output`,
            );
          }
        }
      }
    }
  }

  /**
   * Every workspace package must have its role stated in the root AGENTS.md.
   *
   * The package list is the repo's architecture, and AGENTS.md is where that
   * architecture is written down. Eleven packages were missing from it, including
   * three of the four largest; a boundary nobody has stated is a boundary nobody
   * can enforce, and the phantom dependencies above are what that gap produced.
   */
  const rootAgents = readFileSync(path.join(repositoryRoot, 'AGENTS.md'), 'utf8');
  for (const directory of packageDirectories) {
    const name = path.basename(directory);
    const parent = path.basename(path.dirname(directory));
    const label = parent === 'packages' ? `packages/${name}` : name;
    if (parent !== 'packages') continue;
    if (!rootAgents.includes(`\`${label}\``)) {
      violations.push(`${label} has no role documented in AGENTS.md`);
    }
  }

  if (violations.length > 0) {
    console.error('Workspace dependency check failed:');
    for (const violation of violations) console.error(`- ${violation}`);
    process.exitCode = 1;
  } else {
    console.log(`Workspace dependencies OK (${packageDirectories.length} manifests checked).`);
  }
}

if (process.argv[1]?.endsWith('workspace-dependencies.ts')) {
  main();
}
