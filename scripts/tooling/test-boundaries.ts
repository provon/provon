import path from 'node:path';
import ts from 'typescript';

/**
 * Test-only source classification: `*.test` / `*.spec` stems and the
 * `__tests__`, `__fixtures__`, `__mocks__`, `test` directories. The suffix list
 * and the directory regex below are maintained separately; consumers must not
 * derive one from the other.
 */
export const TEST_SOURCE_SUFFIXES = ['test', 'spec'] as const;
export const TEST_SOURCE_DIRECTORIES = ['__tests__', '__fixtures__', '__mocks__', 'test'] as const;

const suffixPattern = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const directoryPattern = /(^|[/\\])(?:__tests__|__fixtures__|__mocks__|test)(?:[/\\]|$)/;

/** True when a relative or absolute location points at a test-only source file. */
export function isTestSource(location: string): boolean {
  const normalized = location.replace(/\\/g, '/');
  return suffixPattern.test(normalized) || directoryPattern.test(normalized);
}

/**
 * Relative specifiers are normalized against the importer directory; bare
 * specifiers keep their literal form (alias resolution belongs to the caller).
 */
function resolvesToTestSource(importerLocation: string, specifier: string): boolean {
  let target: string;
  if (specifier.startsWith('.')) {
    const importerDir = path.posix.dirname(importerLocation.replace(/\\/g, '/'));
    target = path.posix.normalize(path.posix.join(importerDir, specifier));
  } else {
    target = specifier;
  }
  if (isTestSource(target)) return true;
  if (!/\.[cm]?[jt]sx?$/.test(target)) return isTestSource(`${target}.ts`);
  return false;
}

/** Read actual module references, including re-exports, side effects and lazy imports. */
export function sourceImportSpecifiers(location: string, contents: string): string[] {
  const source = ts.createSourceFile(
    location,
    contents,
    ts.ScriptTarget.Latest,
    true,
    location.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const specifiers: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
        specifiers.push(node.moduleSpecifier.text);
      }
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      specifiers.push(node.moduleReference.expression.text);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteralLike(node.argument.literal)
    ) {
      specifiers.push(node.argument.literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return specifiers;
}

export function testSourceImportViolations(location: string, contents: string): string[] {
  const violations: string[] = [];
  // Workbench (dev) pages are explicitly omitted by the production route materializer.
  // They may consume nearby samples, but must still use relative source imports.
  const importerIsTest =
    isTestSource(location) ||
    /^packages\/app\/src\/workbench\/product-modules\/[^/]+\/routes\/\(dev\)\//.test(
      location.replace(/\\/g, '/'),
    );
  for (const specifier of sourceImportSpecifiers(location, contents)) {
    if (!resolvesToTestSource(location, specifier)) continue;
    if (!importerIsTest) {
      violations.push(`${location} imports test-only source ${specifier}`);
    } else if (!specifier.startsWith('.')) {
      violations.push(
        `${location} imports test-only source ${specifier} through a package; use a relative source path`,
      );
    }
  }
  return violations;
}
